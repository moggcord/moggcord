/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const source = readFileSync(join(root, "src/moggcordplugins/soundboardStudio.desktop/vendor/signalsmith-stretch/SignalsmithStretch.mjs"), "utf8")
    .replace("let _export=SignalsmithStretch;export default _export;", "");
const SAMPLE_RATE = 48_000;
const BLOCK = 128;

function spectrum(samples, sampleRate) {
    const peaks = [];
    for (let frequency = 70; frequency <= 1000; frequency++) {
        const coefficient = 2 * Math.cos(2 * Math.PI * frequency / sampleRate);
        let previous = 0;
        let previous2 = 0;
        for (const sample of samples) {
            const value = sample + coefficient * previous - previous2;
            previous2 = previous;
            previous = value;
        }
        peaks.push({ frequency, energy: previous ** 2 + previous2 ** 2 - coefficient * previous * previous2 });
    }
    peaks.sort((left, right) => right.energy - left.energy);
    const selected = [];
    for (const peak of peaks) {
        if (selected.every(value => Math.abs(value.frequency - peak.frequency) > 8)) selected.push(peak);
        if (selected.length === 5) break;
    }
    return selected.map(value => ({ frequency: value.frequency, energy: Number(value.energy.toFixed(5)) }));
}

function fundamental(samples, sampleRate) {
    const candidates = [];
    for (let lag = Math.floor(sampleRate / 800); lag < Math.ceil(sampleRate / 60); lag++) {
        let numerator = 0;
        let first = 0;
        let second = 0;
        for (let index = 0; index < samples.length - lag; index++) {
            numerator += samples[index] * samples[index + lag];
            first += samples[index] ** 2;
            second += samples[index + lag] ** 2;
        }
        candidates.push({ lag, correlation: numerator / Math.sqrt(first * second) });
    }
    const maximum = Math.max(...candidates.map(value => value.correlation));
    const best = candidates.find((value, index) => index > 0 && index < candidates.length - 1
        && value.correlation > Math.max(0.7, maximum * 0.96)
        && value.correlation >= candidates[index - 1].correlation && value.correlation > candidates[index + 1].correlation);
    return best ? { hz: sampleRate / best.lag, correlation: best.correlation } : { hz: null, correlation: maximum };
}

export async function createActualPitchProcessor(sampleRate = SAMPLE_RATE, configuration = { preset: "default" }) {
    let Processor;
    let ready;
    const readyPromise = new Promise(resolve => { ready = resolve; });
    const replies = new Map();
    const port = { onmessage: null, postMessage(data) { if (data[0] === "ready") ready(); else replies.set(data[0], data[1]); } };
    const context = vm.createContext({
        console, WebAssembly, atob, TextDecoder, TextEncoder,
        sampleRate, currentTime: 0,
        AudioWorkletProcessor: class { constructor() { this.port = port; } },
        registerProcessor(name, value) { Processor = value; }
    });
    vm.runInContext(source, context);
    const processor = new Processor({ numberOfOutputs: 1, outputChannelCount: [2] });
    await readyPromise;
    port.onmessage({ data: [1, "configure", configuration] });
    port.onmessage({ data: [2, "latency"] });
    return { processor, context, port, latencySeconds: replies.get(2) };
}

export async function measureGeneratedPitch(semitones, compensate, harmonic, options = {}) {
    const sampleRate = options.sampleRate ?? SAMPLE_RATE;
    const { processor, context, port, latencySeconds } = await createActualPitchProcessor(sampleRate, options.configuration);
    port.onmessage({ data: [3, "schedule", { active: true, semitones, formantCompensation: compensate, formantBaseHz: 0, outputTime: 0 }] });
    const output = [[], []];
    for (let block = 0; block < Math.ceil(sampleRate * 2.5 / BLOCK); block++) {
        context.currentTime = block * BLOCK / sampleRate;
        const inputs = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
        const outputs = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
        for (let channel = 0; channel < 2; channel++) {
            const frequency = channel ? 330 : 220;
            for (let index = 0; index < BLOCK; index++) {
                const time = (block * BLOCK + index) / sampleRate;
                let value = 0;
                for (let partial = 1; partial <= (harmonic ? 8 : 1); partial++) {
                    const formant = harmonic ? 0.3 + Math.exp(-(((partial * frequency - 700) / 230) ** 2)) : 1;
                    value += Math.sin(2 * Math.PI * frequency * partial * time) * formant / partial;
                }
                inputs[channel][index] = value * 0.035;
            }
        }
        processor.process([inputs], [outputs], {});
        if (block * BLOCK > sampleRate * 1.5)
            for (let channel = 0; channel < 2; channel++) output[channel].push(...outputs[channel]);
    }
    return {
        semitones, compensate, harmonic, sampleRate, configuration: options.configuration ?? { preset: "default" }, latencyMs: latencySeconds * 1_000,
        channels: output.map((samples, channel) => {
            const values = samples.slice(-16_384);
            return { expected: (channel ? 330 : 220) * 2 ** (semitones / 12), fundamental: fundamental(values, sampleRate),
                peaks: options.includeSpectrum === false ? [] : spectrum(values, sampleRate), rms: Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length) };
        })
    };
}

export async function measureGeneratedPitchLatency(configuration, sampleRate = SAMPLE_RATE) {
    const { processor, context, port, latencySeconds } = await createActualPitchProcessor(sampleRate, configuration);
    port.onmessage({ data: [3, "schedule", { active: true, semitones: -2.5, formantCompensation: false, outputTime: 0 }] });
    const reference = [];
    const actual = [];
    const timings = [];
    const windowFrames = Math.round(sampleRate * 0.005);
    const envelope = [];
    let seed = 12_345_678;
    for (let index = 0; index < 62; index++) {
        seed = Math.imul(seed, 1_664_525) + 1_013_904_223 | 0;
        envelope.push(0.1 + (seed >>> 0) / 4_294_967_296 * 0.9);
    }
    let count = 0;
    let inputEnergy = 0;
    let outputEnergy = 0;
    for (let block = 0; block < Math.ceil(sampleRate * 6 / BLOCK); block++) {
        context.currentTime = block * BLOCK / sampleRate;
        const inputs = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
        const outputs = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
        for (let index = 0; index < BLOCK; index++) {
            const time = (block * BLOCK + index) / sampleRate;
            const step = Math.floor(time * 10);
            const amplitude = envelope[step] + (envelope[step + 1] - envelope[step]) * Math.min(1, (time * 10 - step) * 5);
            let wave = 0;
            for (let partial = 1; partial <= 8; partial++) wave += Math.sin(time * 2 * Math.PI * 220 * partial) / partial;
            inputs[0][index] = inputs[1][index] = wave * 0.035 * amplitude;
        }
        const startedAt = performance.now();
        processor.process([inputs], [outputs], {});
        if (context.currentTime >= 0.5) timings.push(performance.now() - startedAt);
        for (let index = 0; index < BLOCK; index++) {
            inputEnergy += inputs[0][index] ** 2;
            outputEnergy += outputs[0][index] ** 2;
            if (++count < windowFrames) continue;
            reference.push(Math.sqrt(inputEnergy / count));
            actual.push(Math.sqrt(outputEnergy / count));
            count = inputEnergy = outputEnergy = 0;
        }
    }
    const windowMs = windowFrames / sampleRate * 1_000;
    const correlate = (fromMs, toMs) => {
        let best = { lagMs: 0, correlation: -1 };
        for (let lag = 0; lag <= Math.round(2_000 / windowMs); lag++) {
            let xx = 0;
            let yy = 0;
            let xy = 0;
            let xSum = 0;
            let ySum = 0;
            let length = 0;
            for (let index = Math.ceil(fromMs / windowMs); index < Math.floor(toMs / windowMs) && index + lag < actual.length; index++) {
                const x = reference[index];
                const y = actual[index + lag];
                xx += x * x;
                yy += y * y;
                xy += x * y;
                xSum += x;
                ySum += y;
                length++;
            }
            const correlation = (xy - xSum * ySum / length) / Math.sqrt((xx - xSum * xSum / length) * (yy - ySum * ySum / length));
            if (correlation > best.correlation) best = { lagMs: lag * windowMs, correlation };
        }
        return best;
    };
    timings.sort((left, right) => left - right);
    return { sampleRate, configuration, reportedLatencyMs: latencySeconds * 1_000,
        early: correlate(1_000, 2_000), late: correlate(3_000, 4_000),
        nodeProcessMs: { p99: timings[Math.floor(timings.length * 0.99)], max: timings.at(-1), renderBudget: BLOCK / sampleRate * 1_000 } };
}

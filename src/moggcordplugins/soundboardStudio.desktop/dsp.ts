/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { SoundboardSettings } from "./types";

export const MAX_INPUT_GAIN = 60;
export const MAX_MUSIC_VOLUME = 1000;
export const MAX_MICROPHONE_OUTPUT_BOOST = 24;
export const MAX_PITCH_SEMITONES = 12;
export const PEAK_CEILING = 10 ** (-1 / 20);
export const GATE_THRESHOLD = 0.006;
export const PARAMETER_RAMP = 0.02;
export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const MAX_EQ_GAIN = 18;

export function clamp(value: number, minimum: number, maximum: number): number {
    return Number.isFinite(value) ? Math.min(maximum, Math.max(minimum, value)) : minimum;
}

export function volumeGain(value: number): number {
    return clamp(value, 0, 100) / 100;
}

export function musicVolumeGain(value: number): number {
    return clamp(value, 0, MAX_MUSIC_VOLUME) / 100;
}

export function decibelGain(value: number): number {
    return 10 ** (clamp(value, 0, MAX_INPUT_GAIN) / 20);
}

export function microphoneOutputGain(volume: number, boost: number): number {
    return volumeGain(volume) * 10 ** (clamp(boost, 0, MAX_MICROPHONE_OUTPUT_BOOST) / 20);
}

export function samplePeak(values: Float32Array): number {
    let peak = 0;
    for (const value of values) peak = Math.max(peak, Math.abs(value));
    return clamp(peak, 0, 1);
}

export function sampleRms(values: Float32Array): number {
    if (!values.length) return 0;
    let sum = 0;
    for (const value of values) sum += value * value;
    return Math.sqrt(sum / values.length);
}

export function limiterCurve(): Float32Array<ArrayBuffer> {
    const curve = new Float32Array(65537);
    for (let index = 0; index < curve.length; index++) {
        const value = index / (curve.length - 1) * 2 - 1;
        curve[index] = clamp(value, -PEAK_CEILING, PEAK_CEILING);
    }
    return curve;
}

export function configureCompressor(node: DynamicsCompressorNode, settings: SoundboardSettings, now: number): void {
    const enabled = settings.compressor;
    node.threshold.setTargetAtTime(enabled ? -20 : 0, now, PARAMETER_RAMP);
    node.knee.setTargetAtTime(enabled ? 15 : 0, now, PARAMETER_RAMP);
    node.ratio.setTargetAtTime(enabled ? settings.loud ? 3 : 2 : 1, now, PARAMETER_RAMP);
    node.attack.setTargetAtTime(0.004, now, PARAMETER_RAMP);
    node.release.setTargetAtTime(0.15, now, PARAMETER_RAMP);
}

export interface Equalizer {
    input: BiquadFilterNode;
    output: BiquadFilterNode;
    bands: BiquadFilterNode[];
}

export function createEqualizer(context: BaseAudioContext): Equalizer {
    const bands = EQ_FREQUENCIES.map(frequency => {
        const band = context.createBiquadFilter();
        band.type = "peaking";
        band.frequency.value = Math.min(frequency, context.sampleRate / 2 - 1);
        band.Q.value = Math.SQRT2;
        band.gain.value = 0;
        return band;
    });
    for (let index = 1; index < bands.length; index++) bands[index - 1].connect(bands[index]);
    return { input: bands[0], output: bands[bands.length - 1], bands };
}

export function configureEqualizer(equalizer: Equalizer, enabled: boolean, values: readonly number[], now: number): void {
    equalizer.bands.forEach((band, index) => {
        band.gain.setTargetAtTime(enabled ? clamp(values[index] ?? 0, -MAX_EQ_GAIN, MAX_EQ_GAIN) : 0, now, PARAMETER_RAMP);
    });
}

export interface Limiter {
    input: GainNode;
    output: GainNode;
    dry: GainNode;
    wet: GainNode;
}

export function configureLimiter(limiter: Limiter, enabled: boolean, now: number): void {
    limiter.dry.gain.setTargetAtTime(enabled ? 0 : 1, now, PARAMETER_RAMP);
    limiter.wet.gain.setTargetAtTime(enabled ? 1 : 0, now, PARAMETER_RAMP);
}

export function createLimiter(context: BaseAudioContext): Limiter {
    const input = context.createGain();
    const output = context.createGain();
    const dry = context.createGain();
    const wet = context.createGain();
    dry.gain.value = 0;
    wet.gain.value = 1;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -3;
    compressor.knee.value = 0;
    compressor.ratio.value = 20;
    compressor.attack.value = 0.001;
    compressor.release.value = 0.08;
    const ceiling = context.createWaveShaper();
    ceiling.curve = limiterCurve();
    ceiling.oversample = "none";
    input.connect(compressor).connect(ceiling).connect(wet).connect(output);
    input.connect(dry).connect(output);
    return { input, output, dry, wet };
}

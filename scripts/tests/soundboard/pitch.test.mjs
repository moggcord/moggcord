/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(import.meta.url);
const ts = require("typescript");
const processorSource = readFileSync(join(root, "src/moggcordplugins/soundboardStudio.desktop/vendor/signalsmith-stretch/SignalsmithStretch.mjs"), "utf8");
const sourceContainer = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(join(root, "src/moggcordplugins/soundboardStudio.desktop/vendor/signalsmith-stretch/processor-source.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, { module: sourceContainer, exports: sourceContainer.exports });
const compiled = ts.transpileModule(readFileSync(join(root, "src/moggcordplugins/soundboardStudio.desktop/pitch.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
}).outputText;

function harness() {
    const state = { modules: [], blobs: [], revoked: [], gains: [], processors: [], messages: [], errors: [], gate: undefined, moduleError: false, processorFailureBeforeReady: false, noScheduleReply: false, noShutdownReply: false, timeout: 10_000, shutdownTimeout: 500 };
    class Param {
        value = 1;
        events = [];
        cancelScheduledValues() {}
        cancelAndHoldAtTime() {}
        setValueAtTime(value) { this.value = value; this.events.push(["set", value]); }
        linearRampToValueAtTime(value) { this.value = value; this.events.push(["ramp", value]); }
    }
    class Node {
        gain = new Param();
        edges = new Set();
        connect(node) { this.edges.add(node); return node; }
        disconnect(node) { if (node) this.edges.delete(node); else this.edges.clear(); }
    }
    class Worklet extends Node {
        constructor(context, name, options) {
            super();
            this.options = options;
            this.name = name;
            this.port = {
                closed: false,
                close: () => { this.port.closed = true; },
                postMessage: message => {
                    state.messages.push(message);
                    const [id, method] = message;
                    queueMicrotask(() => {
                        if (state.noScheduleReply && method === "schedule") return;
                        if (message[2]?.SoundboardStudioPitchShutdown === true) {
                            this.shutdownReceived = true;
                            if (state.noShutdownReply) return;
                            this.port.onmessage?.({ data: ["SoundboardStudioPitchShutdown"] });
                            return;
                        }
                        if (!this.port.closed) this.port.onmessage?.({ data: [id, method === "latency" ? 0.1 : undefined] });
                    });
                }
            };
            state.processors.push(this);
            queueMicrotask(() => state.processorFailureBeforeReady ? this.onprocessorerror?.() : this.port.onmessage?.({ data: ["ready", {}] }));
        }
    }
    const context = {
        currentTime: 0,
        createGain() { const gain = new Node(); state.gains.push(gain); return gain; },
        audioWorklet: { async addModule(url) {
            state.modules.push(url);
            if (state.gate) await state.gate;
            if (state.moduleError) throw new Error("fixture module load failure");
        } }
    };
    const module = { exports: {} };
    const runtime = vm.createContext({
        module, exports: module.exports, AbortController, Blob, AudioWorkletNode: Worklet,
        URL: { createObjectURL: blob => { state.blobs.push(blob); return `blob:fixture-${state.modules.length}`; }, revokeObjectURL: url => state.revoked.push(url) },
        setTimeout: (callback, delay) => setTimeout(callback, delay === 10_000 ? state.timeout : delay === 500 ? state.shutdownTimeout : delay), clearTimeout,
        require(name) {
            if (name === "@utils/Logger") return { Logger: class { error(value) { state.errors.push(value); } warn(value) { state.errors.push(value); } } };
            if (name === "./vendor/signalsmith-stretch/processor-source") return sourceContainer.exports;
            throw new Error(`Unexpected dependency ${name}`);
        }
    });
    vm.runInContext(compiled, runtime);
    return { state, context, api: module.exports };
}

test("the official vendored WASM worklet and license retain their pinned source hashes", () => {
    assert.equal(createHash("sha256").update(processorSource).digest("hex"), "97530b11d5bc01015af4cde40d6aa55ff10c40aa1294ca4c8c5762027d517a46");
    assert.equal(createHash("sha256").update(readFileSync(join(root, "src/moggcordplugins/soundboardStudio.desktop/vendor/signalsmith-stretch/LICENSE.txt"))).digest("hex"), "ee2ef82481ffb445ecdd4b3a4c1f82c0cddb2da8fe39d8e8dc384fffb3e7f06f");
    assert.equal(sourceContainer.exports.default, processorSource);
    assert.equal(createHash("sha256").update(sourceContainer.exports.default).digest("hex"), "97530b11d5bc01015af4cde40d6aa55ff10c40aa1294ca4c8c5762027d517a46");
});

test("default and zero pitch preserve an exact dry path without loading any worklet", async () => {
    const { state, context, api } = harness();
    assert.equal(state.gains.length, 0);
    const effect = api.createPitchEffect(context);
    await effect.setPitch(0);
    assert.equal(state.modules.length, 0);
    assert.equal(state.processors.length, 0);
    assert.equal(state.gains[2].gain.value, 1);
    assert.equal(state.gains[3].gain.value, 0);
    assert.equal(effect.latencySeconds, 0);
    assert.equal(effect.input.channelCountMode, undefined);
    assert.equal(effect.output.channelCountMode, undefined);
    assert.equal(state.gains[3].edges.size, 0);
    effect.dispose();
});

test("the adapter requests stable stereo pitch without formant compensation or live rate changes and revokes its Blob", async () => {
    const { state, context, api } = harness();
    const effect = api.createPitchEffect(context);
    const first = effect.setPitch(5.04);
    assert.equal(effect.setPitch(5.04), first);
    await first;
    assert.equal(state.modules.length, 1);
    assert.deepEqual(state.revoked, state.modules);
    assert.equal(effect.latencySeconds, 0.1);
    assert.deepEqual(JSON.parse(JSON.stringify(state.messages.find(message => message[1] === "configure")[2])), { blockMs: 80, intervalMs: 20, splitComputation: true });
    const options = state.processors[0].options;
    assert.equal(options.channelCount, 2);
    assert.deepEqual(Array.from(options.outputChannelCount), [2]);
    const schedule = state.messages.find(message => message[1] === "schedule")[2];
    assert.equal(schedule.semitones, 5);
    assert.equal(schedule.formantCompensation, false);
    assert.equal(schedule.formantBaseHz, 0);
    assert.equal("rate" in schedule, false);
    assert.equal(state.gains[2].gain.value, 0);
    assert.equal(state.gains[3].gain.value, 1);
    await effect.setPitch(0);
    assert.equal(state.gains[2].gain.value, 1);
    assert.equal(state.gains[3].gain.value, 0);
    assert.equal(state.gains[3].edges.size, 0);
    assert.ok(state.messages.some(message => message[1] === "stop"));
    effect.dispose();
    await Promise.resolve();
    assert.equal(state.processors[0].port.closed, true);
    assert.equal(state.processors[0].shutdownReceived, true);
});

test("turning pitch off keeps only one reusable processor and disposal requests its terminal shutdown", async () => {
    const { state, context, api } = harness();
    const effect = api.createPitchEffect(context);
    await effect.setPitch(3);
    await effect.setPitch(0);
    assert.equal(state.processors[0].port.closed, false);
    assert.equal(state.processors[0].shutdownReceived, undefined);
    await effect.setPitch(-3);
    assert.equal(state.processors.length, 1);
    effect.dispose();
    await Promise.resolve();
    assert.equal(state.processors[0].shutdownReceived, true);
    assert.equal(state.processors[0].port.closed, true);
});

test("the actual managed vendor processor acknowledges valid stop markers and permanently returns false after shutdown", async () => {
    const { state, context, api } = harness();
    const effect = api.createPitchEffect(context);
    await effect.setPitch(3);
    const managedSource = (await state.blobs[0].text()).replace("let _export=SignalsmithStretch;export default _export;", "");
    let Processor;
    let ready;
    const messages = [];
    const listeners = [];
    const initialized = new Promise(resolve => { ready = resolve; });
    const port = {
        onmessage: null, start() {},
        addEventListener(name, listener) { assert.equal(name, "message"); listeners.push(listener); },
        postMessage(data) { messages.push(data); if (data[0] === "ready") ready(); }
    };
    const runtime = vm.createContext({ console, WebAssembly, atob, TextDecoder, TextEncoder,
        sampleRate: 48_000, currentTime: 0,
        AudioWorkletProcessor: class { constructor() { this.port = port; } },
        registerProcessor(name, value) { assert.equal(name, "signalsmith-stretch"); Processor = value; }
    });
    vm.runInContext(managedSource, runtime);
    const actual = new Processor({ numberOfOutputs: 1, outputChannelCount: [2] });
    await initialized;
    const dispatch = data => {
        const event = { data };
        port.onmessage(event);
        for (const listener of listeners) listener(event);
    };
    const inputs = [[new Float32Array(128), new Float32Array(128)]];
    const outputs = [[new Float32Array(128).fill(1), new Float32Array(128).fill(1)]];
    dispatch([1, "stop"]);
    assert.equal(actual.process(inputs, outputs, {}), true);
    dispatch([-1, "stop", { SoundboardStudioPitchShutdown: true }]);
    assert.ok(messages.some(message => message[0] === "SoundboardStudioPitchShutdown"));
    assert.equal(actual.process(inputs, outputs, {}), false);
    assert.equal(actual.process(inputs, outputs, {}), false);
    assert.ok(outputs[0].every(channel => channel.every(value => value === 0)));
    effect.dispose();
});

test("a port decoding failure requests terminal shutdown and a missing acknowledgement still closes the private port", async () => {
    const { state, context, api } = harness();
    const effect = api.createPitchEffect(context);
    await effect.setPitch(3);
    state.processors[0].port.onmessageerror();
    await Promise.resolve();
    assert.equal(state.processors[0].shutdownReceived, true);
    assert.equal(state.processors[0].port.closed, true);
    state.noShutdownReply = true;
    state.shutdownTimeout = 20;
    await effect.setPitch(4);
    effect.dispose();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(state.processors[1].shutdownReceived, true);
    assert.equal(state.processors[1].port.closed, true);
});

test("turning pitch off during module loading cannot later activate the wet path", async () => {
    const { state, context, api } = harness();
    let release;
    state.gate = new Promise(resolve => { release = resolve; });
    const effect = api.createPitchEffect(context);
    const loading = effect.setPitch(8);
    await Promise.resolve();
    await effect.setPitch(0);
    release();
    await loading;
    assert.equal(state.gains[2].gain.value, 1);
    assert.equal(state.gains[3].gain.value, 0);
    assert.ok(!state.messages.some(message => message[1] === "schedule"));
    effect.dispose();
});

test("turning pitch off after scheduling but before wet activation stops the processor without a late fade", async () => {
    const { state, context, api } = harness();
    const effect = api.createPitchEffect(context);
    const activating = effect.setPitch(6);
    while (!state.messages.some(message => message[1] === "schedule")) await new Promise(resolve => setImmediate(resolve));
    await effect.setPitch(0);
    await activating;
    assert.equal(state.messages.at(-1)[1], "stop");
    assert.equal(state.gains[2].gain.value, 1);
    assert.equal(state.gains[3].gain.value, 0);
    assert.equal(state.gains[3].edges.size, 0);
    effect.dispose();
});

test("a superseded loading failure stays dry without reporting a failure for the latest off request", async () => {
    const { state, context, api } = harness();
    let release;
    state.gate = new Promise(resolve => { release = resolve; });
    state.moduleError = true;
    const effect = api.createPitchEffect(context);
    const activating = effect.setPitch(6);
    await effect.setPitch(0);
    release();
    await activating;
    assert.equal(state.errors.length, 0);
    assert.equal(state.gains[2].gain.value, 1);
    effect.dispose();
});

test("failed loading reports an error, retains the original dry microphone and allows a later retry", async () => {
    const { state, context, api } = harness();
    state.moduleError = true;
    const effect = api.createPitchEffect(context);
    await assert.rejects(effect.setPitch(-5), /original microphone is still active/);
    assert.equal(state.gains[2].gain.value, 1);
    assert.equal(state.gains[3].gain.value, 0);
    assert.deepEqual(state.revoked, state.modules);
    state.moduleError = false;
    await effect.setPitch(-5);
    assert.equal(state.modules.length, 2);
    assert.equal(state.gains[3].gain.value, 1);
    effect.dispose();
});

test("unsupported or timed out initialization never silently enables pitch", async () => {
    const missing = harness();
    missing.context.audioWorklet = undefined;
    const absent = missing.api.createPitchEffect(missing.context);
    await assert.rejects(absent.setPitch(3), /original microphone is still active/);
    assert.equal(missing.state.gains[2].gain.value, 1);
    absent.dispose();
    const stalled = harness();
    stalled.state.timeout = 20;
    stalled.state.gate = new Promise(() => {});
    const effect = stalled.api.createPitchEffect(stalled.context);
    await assert.rejects(effect.setPitch(3), /original microphone is still active/);
    assert.equal(stalled.state.gains[2].gain.value, 1);
    assert.equal(stalled.state.gains[3].gain.value, 0);
    assert.deepEqual(stalled.state.revoked, stalled.state.modules);
    effect.dispose();
});

test("processor failure restores dry audio and notifies the owner without closing its context", async () => {
    const { state, context, api } = harness();
    const errors = [];
    const effect = api.createPitchEffect(context, error => errors.push(error));
    await effect.setPitch(4);
    state.processors[0].onprocessorerror();
    assert.equal(errors.length, 1);
    assert.equal(state.gains[2].gain.value, 1);
    assert.equal(state.gains[3].gain.value, 0);
    assert.equal(state.processors[0].port.closed, true);
    await effect.setPitch(0);
    await effect.setPitch(3);
    assert.equal(state.processors.length, 2);
    assert.equal(state.gains[3].gain.value, 1);
    effect.dispose();
});

test("a processor initialization failure rejects the current pitch request instead of reporting success", async () => {
    const { state, context, api } = harness();
    state.processorFailureBeforeReady = true;
    const errors = [];
    const effect = api.createPitchEffect(context, error => errors.push(error));
    await assert.rejects(effect.setPitch(6), /original microphone is still active/);
    assert.equal(errors.length, 1);
    assert.equal(state.gains[2].gain.value, 1);
    assert.equal(state.gains[3].gain.value, 0);
    effect.dispose();
});

test("an unresponsive processor request returns to dry audio and a later request creates a fresh processor", async () => {
    const { state, context, api } = harness();
    state.timeout = 20;
    state.noScheduleReply = true;
    const effect = api.createPitchEffect(context);
    await assert.rejects(effect.setPitch(6), /original microphone is still active/);
    assert.equal(state.processors[0].port.closed, true);
    assert.equal(state.processors[0].shutdownReceived, true);
    assert.equal(state.gains[2].gain.value, 1);
    assert.equal(state.gains[3].edges.size, 0);
    state.noScheduleReply = false;
    await effect.setPitch(6);
    assert.equal(state.processors.length, 2);
    assert.equal(state.gains[3].gain.value, 1);
    effect.dispose();
});

test("disposal cancels pending initialization, is idempotent and never late-connects a wet processor", async () => {
    const { state, context, api } = harness();
    let release;
    state.gate = new Promise(resolve => { release = resolve; });
    const effect = api.createPitchEffect(context);
    const loading = effect.setPitch(7);
    effect.dispose();
    effect.dispose();
    release();
    await loading;
    assert.equal(state.processors.length, 0);
    assert.equal(state.gains[3].gain.value, 0);
    assert.equal(state.gains[0].edges.size, 0);
    await assert.rejects(effect.setPitch(1), /closed/);
});

test("pitch controls reject nonfinite values and quantize within the requested octave range", async () => {
    const { state, context, api } = harness();
    const effect = api.createPitchEffect(context);
    await assert.rejects(effect.setPitch(NaN), /finite/);
    assert.equal(state.modules.length, 0);
    await effect.setPitch(99);
    assert.equal(state.messages.filter(message => message[1] === "schedule").at(-1)[2].semitones, 12);
    await effect.setPitch(-11.96);
    assert.equal(state.messages.filter(message => message[1] === "schedule").at(-1)[2].semitones, -12);
    effect.dispose();
});

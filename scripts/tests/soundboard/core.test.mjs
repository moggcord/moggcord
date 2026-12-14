/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(new URL("../../../package.json", import.meta.url));
const { transform } = require("esbuild");
const root = new URL("../../../src/moggcordplugins/soundboardStudio.desktop/", import.meta.url);
const dspCode = (await transform(await readFile(new URL("dsp.ts", root), "utf8"), { loader: "ts", format: "cjs" })).code;
const spatialCode = (await transform(await readFile(new URL("spatial.ts", root), "utf8"), { loader: "ts", format: "cjs" })).code;
const engineCode = (await transform(await readFile(new URL("engine.ts", root), "utf8"), { loader: "ts", format: "cjs" })).code;
const tick = () => new Promise(resolve => setImmediate(resolve));

function evaluate(code, imports = {}, globals = {}) {
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, require: name => {
        assert(Object.hasOwn(imports, name), `Unexpected import ${name}`);
        return imports[name];
    }, Float32Array, Uint32Array, ArrayBuffer, Blob, File, URL, crypto, DOMException, Error, ...globals });
    return module.exports;
}
const dsp = evaluate(dspCode);
const spatial = evaluate(spatialCode, { "./dsp": dsp });

test("icons can load before Discord exposes React and render only when called", async () => {
    const code = (await transform(await readFile(new URL("icons.tsx", root), "utf8"), {
        loader: "tsx", format: "cjs", jsxFactory: "VencordCreateElement", jsxFragment: "VencordFragment"
    })).code;
    let reactReady = false;
    let elements = 0;
    const icons = evaluate(code, {}, {
        VencordFragment: Symbol.for("react.fragment"),
        VencordCreateElement(type, props, ...children) {
            assert(reactReady, "React must not be accessed while the plugin imports are loading");
            elements++;
            return { type, props, children };
        }
    });
    assert.equal(elements, 0);
    reactReady = true;
    assert.equal(icons.Icon({ name: "mic" }).type, "svg");
    assert.equal(icons.Icon({ name: "wave" }).type, "svg");
    assert(elements > 0);
});

function fixture(options = {}) {
    const log = { captures: [], routing: [], sinks: [], plays: [], saved: [], contexts: [], contextOptions: [], tracks: [], timers: new Set(), listeners: new Map(), bufferSources: [], oscillators: [], pitchEffects: [], audios: [], decoded: 0, urls: [], revoked: [] };
    class Track {
        readyState = "live";
        label = "USB Microphone";
        handlers = new Map();
        stopped = 0;
        constraints = {};
        constructor(deviceId = "physical-mic") { this.deviceId = deviceId; log.tracks.push(this); }
        getSettings() { return { deviceId: this.deviceId }; }
        getConstraints() { return structuredClone(this.constraints); }
        stop() { this.readyState = "ended"; this.stopped++; }
        addEventListener(name, handler) { this.handlers.set(name, handler); }
        async applyConstraints(value) { await options.applyConstraints?.(value); this.constraints = value; }
        clone() { return new Track(this.deviceId); }
    }
    class Stream {
        constructor(tracks = [new Track()]) { this.tracks = tracks; }
        getAudioTracks() { return this.tracks; }
        getTracks() { return this.tracks; }
        clone() { return new Stream(this.tracks.map(track => track.clone())); }
    }
    const parameter = () => ({ value: 0, setTargetAtTime(value) { this.value = value; } });
    const node = () => ({ edges: [], gain: parameter(), frequency: parameter(), Q: parameter(), pan: parameter(), threshold: parameter(), knee: parameter(), ratio: parameter(), attack: parameter(), release: parameter(),
        connect(target) { this.edges.push(target); return target; }, disconnect() { this.edges.length = 0; } });
    class Context {
        currentTime = 0;
        state = "running";
        sampleRate = 48000;
        closed = false;
        constructor(settings = {}) {
            log.contextOptions.push(settings);
            if (settings.sinkId) throw new Error("Silent contexts must not be requested");
            if (settings.sampleRate && options.fixedRateFails) throw new Error("Requested sample rate unsupported");
            this.options = settings;
            this.sampleRate = settings.sampleRate ?? options.defaultRate ?? 48000;
            if (options.silentSupport) this.sinkId = options.contextSinkId ?? "";
            log.contexts.push(this);
        }
        createGain() { return node(); }
        createBiquadFilter() { return node(); }
        createStereoPanner() { return node(); }
        createPanner() { return { ...node(), positionX: parameter(), positionY: parameter(), positionZ: parameter() }; }
        createPeriodicWave(real, imaginary, options) { return { real, imaginary, options }; }
        createOscillator() {
            const oscillator = { ...node(), starts: 0, stops: 0, setPeriodicWave(wave) { this.wave = wave; }, start(time) { this.starts++; this.startTime = time; }, stop() { this.stops++; } };
            log.oscillators.push(oscillator);
            return oscillator;
        }
        createDynamicsCompressor() { return node(); }
        createWaveShaper() { return node(); }
        createAnalyser() { return { ...node(), getFloatTimeDomainData(array) { array.fill(0.1); } }; }
        createMediaStreamDestination() { return { ...node(), stream: new Stream() }; }
        createMediaStreamSource(stream) { return { ...node(), stream }; }
        createMediaElementSource(element) { return { ...node(), element }; }
        createBufferSource() { const source = { ...node(), starts: 0, stops: 0, start() { this.starts++; }, stop() { this.stops++; } }; log.bufferSources.push(source); return source; }
        async decodeAudioData() { log.decoded++; if (options.decode) return options.decode(); return { duration: 2, sampleRate: 48000, numberOfChannels: 1, length: 96000 }; }
        async resume() { this.state = "running"; }
        async close() { this.closed = true; this.state = "closed"; }
    }
    if (options.silentSupport) Context.prototype.setSinkId = async function (sink) { this.sinkId = sink; };
    class Audio {
        paused = true;
        currentTime = 0;
        duration = options.musicDuration ?? 180;
        readyState = 4;
        handlers = new Map();
        constructor() { log.audios.push(this); }
        async setSinkId(id) { this.sinkId = id; log.sinks.push(id); }
        async play() { this.paused = false; log.plays.push(this); }
        pause() { this.paused = true; }
        addEventListener(event, callback) { this.handlers.set(event, callback); }
        removeEventListener(event) { this.handlers.delete(event); }
        metadata() { if (!this.src || options.pendingMetadata) return; if (options.invalidMusic) { this.onerror?.(); this.handlers.get("error")?.(); } else { this.onloadedmetadata?.(); this.handlers.get("loadedmetadata")?.(); } }
        load() { queueMicrotask(() => this.metadata()); }
        removeAttribute(name) { if (name === "src") this.src = ""; }
        set src(value) { this._src = value; if (value) queueMicrotask(() => this.metadata()); }
        get src() { return this._src ?? ""; }
    }
    const devices = [
        { kind: "audioinput", deviceId: "physical-mic", label: "USB Microphone" },
        { kind: "audioinput", deviceId: "cable-input", label: "CABLE Output (VB-Audio Virtual Cable)" },
        { kind: "audiooutput", deviceId: "headphones", label: "Headphones (USB Audio)" },
        { kind: "audiooutput", deviceId: "cable-output", label: "CABLE Input (VB-Audio Virtual Cable)" }
    ];
    const mediaDevices = {
        async enumerateDevices() { return devices; },
        async getUserMedia(constraints) {
            log.captures.push(constraints);
            const stream = options.capture ? await options.capture() : new Stream();
            for (const track of stream.getAudioTracks()) track.constraints = structuredClone(constraints.audio);
            return stream;
        },
        addEventListener(name, callback) { log.listeners.set(name, callback); },
        removeEventListener(name) { log.listeners.delete(name); }
    };
    const pitch = {
        createPitchEffect(context, onError) {
            const input = context.createGain();
            const output = context.createGain();
            input.connect(output);
            const effect = { input, output, calls: [], latencySeconds: 0, disposed: false, applied: 0,
                async setPitch(value) {
                    if (value) assert.equal(context.state, "running");
                    this.calls.push(value);
                    await options.pitch?.(value);
                    if (!this.disposed) this.applied = value;
                },
                fail(error) { onError(error); },
                dispose() { this.disposed = true; input.disconnect(); output.disconnect(); }
            };
            log.pitchEffects.push(effect);
            return effect;
        }
    };
    const { SoundboardEngine, cleanSettings, defaultSettings } = evaluate(engineCode, { "./dsp": dsp, "./spatial": spatial, "./pitch": pitch }, {
        AudioContext: Context, Audio, MediaStream: Stream, navigator: { mediaDevices },
        setInterval(callback) { const id = { callback }; log.timers.add(id); return id; }, clearInterval(id) { log.timers.delete(id); },
        setTimeout, clearTimeout, queueMicrotask,
        URL: { createObjectURL(blob) { const url = URL.createObjectURL(blob); log.urls.push(url); return url; }, revokeObjectURL(url) { log.revoked.push(url); URL.revokeObjectURL(url); } }
    });
    const asset = { id: "sound-1", name: "Test sound", duration: 2, blob: new Blob(["audio"], { type: "audio/wav" }), favorite: false };
    const saved = options.saved ?? { settings: { ...defaultSettings, microphoneId: "physical-mic", monitorDeviceId: "headphones", monitor: true }, assets: [asset], tracks: [], slots: [asset.id] };
    const engine = new SoundboardEngine({
        voiceTransport: options.voiceTransport ?? "stream", load: async () => saved, save: async value => { log.saved.push(value); },
        chooseAudioFiles: async () => options.files ?? [], setDiscordMixedInput: async (enabled, stream) => {
            log.routing.push({ enabled, stream });
            if (enabled && options.routeError) throw new Error(options.routeError);
        }
    });
    return { engine, log, Stream, Track, cleanSettings, defaultSettings, devices };
}

test("startup restores the library without microphone capture, playback, monitoring or voice sending", async () => {
    const { engine, log } = fixture();
    await engine.initialize();
    assert.equal(engine.getSnapshot().sounds.length, 1);
    assert.equal(engine.getSnapshot().slots.length, 12);
    assert.equal(engine.getSnapshot().sending, false);
    assert.equal(engine.getSnapshot().settings.monitor, false);
    assert.equal(engine.getSnapshot().microphoneReady, false);
    assert.equal(engine.getSnapshot().voiceTransport, "stream");
    assert.equal(log.captures.length + log.plays.length + log.routing.length + log.contexts.length, 0);
    await engine.dispose();
    assert.equal(log.listeners.size, 0);
});

test("latency diagnostics do not open audio and omit private device and track identifiers", async () => {
    const { engine, log } = fixture();
    await engine.initialize();
    const idle = engine.getVoiceLatencyDiagnostics().join("\n");
    assert.match(idle, /not started/);
    assert.equal(log.contexts.length + log.captures.length + log.routing.length + log.plays.length, 0);
    await engine.startMicrophone();
    const { graph } = engine;
    graph.context.baseLatency = 0.01;
    graph.context.outputLatency = 0.025;
    graph.pitch.latencySeconds = 0.12;
    let rawSettingsReads = 0;
    engine.microphoneStream.getAudioTracks()[0].getSettings = () => { rawSettingsReads++; return { deviceId: "PRIVATE_CAPTURE", latency: 0.04, sampleRate: 44100, channelCount: 2, noiseSuppression: true, autoGainControl: false, echoCancellation: false }; };
    graph.voiceDestination.stream.getAudioTracks()[0].getSettings = () => ({ deviceId: "PRIVATE_GENERATED", latency: 0.002 });
    const captures = log.captures.length;
    const details = engine.getVoiceLatencyDiagnostics().join("\n");
    assert.match(details, /capture latency setting: 40\.0 ms/);
    assert.match(details, /capture format: 44100 Hz, 2 channels/);
    assert.match(details, /actual capture processing: noise suppression ON; automatic gain control OFF; echo cancellation OFF/);
    assert.equal(rawSettingsReads, 1);
    assert.match(details, /mix track latency setting: 2\.0 ms/);
    assert.match(details, /base 10\.0 ms, output 25\.0 ms/);
    assert.match(details, /not outgoing voice latency measurements/);
    assert.match(details, /pitch processing: OFF, 0\.0 ms added pitch latency/);
    assert.equal(details.includes("120.0"), false, "historical processor latency must not be reported as active while pitch is off");
    assert.equal(details.includes("PRIVATE"), false);
    assert.equal(log.captures.length, captures);
    assert.equal(log.routing.length + log.plays.length, 0);
    engine.microphoneStream.getAudioTracks()[0].getSettings = () => ({ sampleRate: Infinity, channelCount: NaN });
    const invalid = engine.getVoiceLatencyDiagnostics().join("\n");
    assert.match(invalid, /sample rate unavailable, channel count unavailable/);
    assert.match(invalid, /noise suppression unknown; automatic gain control unknown; echo cancellation unknown/);
    assert.equal(invalid.includes("Infinity"), false);
    assert.equal(invalid.includes("NaN"), false);
    await engine.dispose();
    assert.match(engine.getVoiceLatencyDiagnostics().join("\n"), /disabled/);
});

test("latency diagnostics distinguish active pitch and unavailable capture hints without changing the route", async () => {
    const { engine, log } = fixture();
    await engine.initialize();
    await engine.startMicrophone();
    engine.graph.pitch.latencySeconds = 0.12;
    engine.microphoneStream.getAudioTracks()[0].getSettings = () => { throw new Error("PRIVATE_SETTINGS_ERROR"); };
    engine.graph.context.baseLatency = Infinity;
    await engine.updateSettings({ microphonePitchEnabled: true, microphonePitchSemitones: 4 });
    const details = engine.getVoiceLatencyDiagnostics().join("\n");
    assert.match(details, /capture latency setting: unavailable/);
    assert.match(details, /base unavailable/);
    assert.match(details, /4\.0 semitones, reported 120\.0 ms/);
    assert.equal(details.includes("PRIVATE"), false);
    assert.equal(log.captures.length, 1);
    assert.equal(log.routing.length + log.plays.length, 0);
    await engine.dispose();
});

test("stream mode uses the ordinary 48 kHz clock even when silent sinks are supported", async () => {
    const { engine, log } = fixture({ silentSupport: true, defaultRate: 44100 });
    await engine.initialize();
    await engine.updateSettings({ microphoneVolume: 70 });
    assert.equal(log.contextOptions.length + log.captures.length + log.plays.length + log.routing.length, 0);
    const id = await engine.importOnlineSound("Clock test", new Blob(["audio"], { type: "audio/mpeg" }));
    const { graph } = engine;
    assert.equal(log.contextOptions.length, 1);
    assert.equal(log.contextOptions[0].sampleRate, 48000);
    assert.equal(log.contextOptions[0].sinkId, undefined);
    assert.equal(graph.context.sampleRate, 48000);
    assert.equal(graph.voicePlayer.srcObject, undefined);
    assert.equal(graph.monitorPlayer.srcObject, graph.monitorDestination.stream);
    assert.match(engine.getVoiceLatencyDiagnostics().join("\n"), /48000 Hz; sink default/);
    assert.equal(log.captures.length + log.plays.length + log.routing.length, 0);
    await engine.playSound(id, true);
    assert.equal(log.sinks.at(-1), "headphones");
    assert(log.plays.every(player => player === graph.monitorPlayer));
    assert.equal(log.bufferSources.at(-1).edges[0], graph.previews);
    await engine.dispose();
    assert(log.contexts.every(context => context.closed));
});

test("the ordinary mixer diagnostics do not expose physical sink device IDs", async () => {
    const { engine, log } = fixture({ silentSupport: true, contextSinkId: "PRIVATE_AUDIO_OUTPUT", defaultRate: 44100 });
    await engine.initialize();
    await engine.importOnlineSound("Fallback", new Blob(["audio"], { type: "audio/mpeg" }));
    assert.equal(log.contextOptions.length, 1);
    assert.equal(log.contextOptions[0].sinkId, undefined);
    assert.equal(log.contextOptions[0].sampleRate, 48000);
    assert.equal(engine.graph.context, log.contexts[0]);
    const diagnostics = engine.getVoiceLatencyDiagnostics().join("\n");
    assert.match(diagnostics, /sink unknown/);
    assert.equal(diagnostics.includes("PRIVATE"), false);
    assert.equal(log.captures.length + log.plays.length + log.routing.length, 0);
    await engine.dispose();
});

test("unsupported fixed-rate contexts fall back to the original clock without changing cable mode", async () => {
    for (const options of [
        { silentSupport: false, fixedRateFails: false, expectedAttempts: 1, expectedRate: 48000 },
        { silentSupport: true, fixedRateFails: false, expectedAttempts: 1, expectedRate: 48000 },
        { silentSupport: true, fixedRateFails: true, expectedAttempts: 2, expectedRate: 44100 }
    ]) {
        const { engine, log } = fixture({ ...options, defaultRate: 44100 });
        await engine.initialize();
        await engine.importOnlineSound("Fallback", new Blob(["audio"], { type: "audio/mpeg" }));
        assert.equal(log.contextOptions.length, options.expectedAttempts);
        assert(log.contextOptions.every(value => value.sinkId === undefined));
        assert.equal(engine.graph.context.sampleRate, options.expectedRate);
        assert.equal(engine.graph.voicePlayer.srcObject, undefined);
        assert.equal(log.captures.length + log.plays.length + log.routing.length, 0);
        await engine.dispose();
    }
    const { engine, log } = fixture({ voiceTransport: "cable", silentSupport: true, fixedRateFails: true, defaultRate: 44100 });
    await engine.initialize();
    await engine.importOnlineSound("Cable", new Blob(["audio"], { type: "audio/mpeg" }));
    assert.equal(log.contextOptions.length, 1);
    assert.equal(log.contextOptions[0].latencyHint, "interactive");
    assert.equal(log.contextOptions[0].sampleRate, undefined);
    assert.equal(log.contextOptions[0].sinkId, undefined);
    assert.equal(engine.graph.context.sampleRate, 44100);
    assert.equal(engine.graph.voicePlayer.srcObject, engine.graph.voiceDestination.stream);
    assert.equal(engine.graph.monitorPlayer.srcObject, engine.graph.monitorDestination.stream);
    assert.equal(log.captures.length + log.plays.length + log.routing.length, 0);
    await engine.dispose();
});

test("physical microphone choices exclude the cable capture endpoint", async () => {
    const { engine, log } = fixture(); await engine.initialize();
    assert.deepEqual(Array.from(engine.getSnapshot().devices, device => device.id), ["physical-mic"]);
    await assert.rejects(engine.selectMicrophone("cable-input"), /not available/);
    assert.equal(log.captures.length, 0); await engine.dispose();
});

test("stream transport passes the mixed stream and never starts a cable playback sink", async () => {
    const { engine, log, Stream } = fixture(); await engine.initialize();
    await engine.setSending(true);
    assert.equal(log.captures.length, 1);
    assert.equal(log.routing.filter(item => item.enabled).length, 1);
    assert(log.routing.find(item => item.enabled).stream instanceof Stream);
    assert.equal(engine.getSnapshot().sending, true);
    assert.equal(log.sinks.length, 0); assert.equal(log.plays.length, 0);
    await engine.setSending(false);
    assert.equal(engine.getSnapshot().sending, false);
    assert.equal(log.routing.at(-1).enabled, false);
    await engine.dispose();
    assert(log.contexts.every(context => context.closed));
    assert.equal(log.timers.size, 0);
    assert(log.tracks.every(track => track.readyState === "ended"));
});

test("a failed voice hook cannot report sending or leave the adapter enabled", async () => {
    const { engine, log } = fixture({ routeError: "The voice hook is unavailable." }); await engine.initialize();
    await assert.rejects(engine.setSending(true), /voice hook/);
    assert.equal(engine.getSnapshot().sending, false);
    assert.match(engine.getSnapshot().error, /voice hook/);
    assert.equal(log.routing.at(-1).enabled, false);
    await engine.dispose();
});

test("turning sending off while microphone permission is pending never activates transmission", async () => {
    let resolveCapture;
    const pending = new Promise(resolve => { resolveCapture = resolve; });
    const { engine, log, Stream } = fixture({ capture: () => pending }); await engine.initialize();
    const start = engine.setSending(true); await tick();
    const stop = engine.setSending(false); resolveCapture(new Stream());
    await Promise.all([start, stop]);
    assert.equal(log.routing.some(item => item.enabled), false);
    assert.equal(engine.getSnapshot().sending, false);
    await engine.dispose();
});

test("disabling during pending capture stops every newly received track", async () => {
    let resolveCapture;
    const pending = new Promise(resolve => { resolveCapture = resolve; });
    const { engine, log, Stream } = fixture({ capture: () => pending }); await engine.initialize();
    const start = engine.setSending(true); await tick();
    const dispose = engine.dispose(); resolveCapture(new Stream());
    await assert.rejects(start, /disabled/); await dispose;
    assert(log.tracks.every(track => track.readyState === "ended"));
    assert.equal(log.routing.some(item => item.enabled), false);
    assert.equal(log.timers.size, 0);
});

test("settings bound gain and levels and do not accept string booleans", () => {
    const { cleanSettings } = fixture();
    const settings = cleanSettings({ microphoneVolume: Infinity, musicVolume: -40, masterVolume: 800, inputGain: 500, monitor: "true", loud: true });
    assert.equal(settings.microphoneVolume, 0); assert.equal(settings.musicVolume, 0);
    assert.equal(settings.masterVolume, 100); assert.equal(settings.inputGain, 60);
    assert.equal(settings.monitor, false); assert.equal(settings.loud, true);
});

test("Loud uses the stronger preset and manual gain remains bounded", async () => {
    const { engine } = fixture(); await engine.initialize();
    await engine.updateSettings({ loud: true }); assert.equal(engine.getSnapshot().settings.inputGain, 18);
    await engine.updateSettings({ inputGain: 100 }); assert.equal(engine.getSnapshot().settings.inputGain, 60);
    await engine.dispose();
});

test("old settings migrate with limiting enabled and independent flat equalizers", () => {
    const { cleanSettings } = fixture();
    const first = cleanSettings({ inputGain: 6, microphoneVolume: 100 });
    const second = cleanSettings(undefined);
    assert.equal(first.inputGain, 6);
    assert.equal(first.microphoneOutputBoost, 0);
    assert.equal(first.limiter, true);
    assert.equal(first.microphonePan, 0);
    assert.equal(first.microphoneStereo, false);
    assert.equal(first.microphoneEqEnabled, false);
    assert.equal(first.musicEqEnabled, false);
    assert.deepEqual(Array.from(first.microphoneEq), Array(10).fill(0));
    first.microphoneEq[0] = 9;
    assert.equal(first.musicEq[0], 0);
    assert.equal(second.microphoneEq[0], 0);
    const malformed = cleanSettings({ microphoneEq: [1, 2], musicEq: [99, -99, NaN, Infinity, "4", 0, 1, 2, 3, 4], limiter: "false", microphoneStereo: "true", microphonePan: -900 });
    assert.deepEqual(Array.from(malformed.microphoneEq), Array(10).fill(0));
    assert.deepEqual(Array.from(malformed.musicEq), [18, -18, 0, 0, 0, 0, 1, 2, 3, 4]);
    assert.equal(malformed.limiter, true);
    assert.equal(malformed.microphoneStereo, false);
    assert.equal(malformed.microphonePan, -100);
});

test("microphone output boost migrates at zero and persists independently from input gain without starting audio", async () => {
    const { engine, log, cleanSettings } = fixture();
    await engine.initialize();
    assert.equal(engine.getSnapshot().settings.microphoneOutputBoost, 0);
    assert.equal(cleanSettings({ microphoneOutputBoost: "12" }).microphoneOutputBoost, 0);
    assert.equal(cleanSettings({ microphoneOutputBoost: Infinity }).microphoneOutputBoost, 0);
    await engine.updateSettings({ inputGain: 60, microphoneOutputBoost: 12 });
    assert.equal(engine.getSnapshot().settings.inputGain, 60);
    assert.equal(log.saved.at(-1).settings.microphoneOutputBoost, 12);
    await engine.updateSettings({ microphoneOutputBoost: 100 });
    assert.equal(engine.getSnapshot().settings.microphoneOutputBoost, 24);
    assert.equal(engine.getSnapshot().settings.inputGain, 60);
    await engine.updateSettings({ inputGain: 7 });
    assert.equal(engine.getSnapshot().settings.microphoneOutputBoost, 24);
    await engine.updateSettings({ microphoneOutputBoost: -10 });
    assert.equal(engine.getSnapshot().settings.microphoneOutputBoost, 0);
    assert.equal(log.saved.at(-1).settings.inputGain, 7);
    assert.equal(log.captures.length + log.plays.length + log.routing.length + log.contexts.length, 0);
    await engine.dispose();
});

test("voice pitch and spatial settings migrate disabled, clamp finite controls and persist without opening audio", async () => {
    const { engine, log, cleanSettings } = fixture();
    await engine.initialize();
    const initial = engine.getSnapshot().settings;
    assert.equal(initial.microphonePitchEnabled, false);
    assert.equal(initial.microphonePitchSemitones, 0);
    assert.equal(initial.microphoneSpatialEnabled, false);
    assert.equal(initial.microphoneSpatialMode, "orbit");
    assert.equal(initial.microphoneSpatialSpeed, 0.5);
    assert.equal(initial.microphoneSpatialWidth, 100);
    assert.equal(initial.microphoneSpatialTilt, 0);
    const malformed = cleanSettings({ microphonePitchSemitones: Infinity, microphoneSpatialSpeed: NaN, microphoneSpatialWidth: "40", microphoneSpatialTilt: Infinity, microphoneSpatialMode: "unknown", microphonePitchEnabled: "true" });
    assert.equal(malformed.microphonePitchSemitones, 0);
    assert.equal(malformed.microphoneSpatialSpeed, 0.5);
    assert.equal(malformed.microphoneSpatialWidth, 100);
    assert.equal(malformed.microphoneSpatialTilt, 0);
    assert.equal(malformed.microphoneSpatialMode, "orbit");
    assert.equal(malformed.microphonePitchEnabled, false);
    await engine.updateSettings({ microphonePitchSemitones: 999, microphoneSpatialEnabled: true, microphoneSpatialMode: "ping-pong", microphoneSpatialSpeed: 99, microphoneSpatialWidth: -30, microphoneSpatialTilt: -999 });
    const saved = log.saved.at(-1).settings;
    assert.equal(saved.microphonePitchSemitones, 12);
    assert.equal(saved.microphoneSpatialMode, "ping-pong");
    assert.equal(saved.microphoneSpatialSpeed, 8);
    assert.equal(saved.microphoneSpatialWidth, 0);
    assert.equal(saved.microphoneSpatialTilt, -90);
    await engine.updateSettings({ microphonePitchSemitones: -1.24, microphoneSpatialSpeed: 0.001 });
    assert.equal(engine.getSnapshot().settings.microphonePitchSemitones, -1.2);
    assert.equal(engine.getSnapshot().settings.microphoneSpatialSpeed, 0.05);
    assert.equal(log.captures.length + log.plays.length + log.routing.length + log.contexts.length, 0);
    await engine.dispose();
});

test("spatial audio uses clock-driven controls on the microphone only and returns to manual pan when disabled", async () => {
    const { engine, log } = fixture();
    await engine.initialize();
    await engine.updateSettings({ microphonePan: 81 });
    await engine.startMicrophone();
    const { graph } = engine;
    const effect = graph.spatial;
    assert.equal(effect.dry.gain.value, 1);
    assert.equal(effect.input.channelCount, 1);
    assert.equal(effect.input.channelCountMode, "explicit");
    assert.equal(effect.manualPan.pan.value, 0.81);
    assert.equal(effect.sweepWet.gain.value + effect.orbitWet.gain.value, 0);
    assert.equal(effect.sine.startTime, effect.cosine.startTime);
    assert.equal(log.timers.size, 1, "only the existing meter timer is needed");
    await engine.updateSettings({ microphoneSpatialEnabled: true, microphoneSpatialMode: "sweep", microphoneSpatialSpeed: 8, microphoneSpatialWidth: 75 });
    assert.equal(effect.sine.frequency.value, 8);
    assert.equal(effect.cosine.frequency.value, 8);
    assert.equal(effect.sweepDepth.gain.value, 0.75);
    assert.equal(effect.sweepWet.gain.value, 1);
    assert.equal(effect.dry.gain.value, 0);
    assert.equal(graph.gate.edges[0], effect.input);
    assert.equal(effect.output.edges[0], graph.microphone);
    assert.equal(graph.music.edges[0], graph.musicEq.input);
    assert.equal(graph.sounds.edges.includes(effect.input), false);
    await engine.updateSettings({ microphoneSpatialMode: "orbit", microphoneSpatialTilt: 45 });
    assert.equal(effect.orbit.panningModel, "HRTF");
    assert.equal(effect.orbit.rolloffFactor, 0);
    assert(Math.abs(effect.orbitX.gain.value - 1 / Math.SQRT2) < 1e-10);
    assert(Math.abs(effect.orbitY.gain.value - 1 / Math.SQRT2) < 1e-10);
    assert.equal(effect.orbitZ.gain.value, -1);
    assert.equal(effect.orbitWet.gain.value, 0.75);
    assert.equal(effect.dry.gain.value, 0.25, "orbit width blends centered dry audio with full-radius HRTF cues");
    await engine.updateSettings({ microphoneSpatialWidth: 0 });
    assert.equal(effect.manualPan.pan.value, 0, "enabled zero width centers rather than using the saved manual pan");
    assert.equal(effect.dry.gain.value, 1);
    await engine.updateSettings({ microphoneSpatialEnabled: false });
    assert.equal(effect.manualPan.pan.value, 0.81);
    assert.equal(engine.getSnapshot().settings.microphonePan, 81);
    await engine.dispose();
    assert.equal(effect.disposed, true);
    assert(log.oscillators.every(oscillator => oscillator.stops === 1 && oscillator.edges.length === 0));
    effect.dispose();
    assert(log.oscillators.every(oscillator => oscillator.stops === 1));
});

test("pitch preparation resumes the context before capture and only processes the microphone path", async () => {
    const observed = [];
    const current = fixture({ saved: { settings: { microphonePitchEnabled: true, microphonePitchSemitones: 6 }, assets: [], tracks: [], slots: [] },
        pitch: value => { if (value) observed.push(current.log.captures.length); } });
    const { engine, log } = current;
    await engine.initialize();
    assert.equal(log.contexts.length, 0);
    await engine.startMicrophone();
    assert.deepEqual(observed, [0]);
    const effect = log.pitchEffects[0];
    const { graph } = engine;
    assert.equal(effect.applied, 6);
    assert.equal(graph.filter.edges[0], effect.input);
    assert.equal(effect.output.edges[0], graph.microphoneEq.input);
    assert.equal(graph.music.edges[0], graph.musicEq.input);
    assert.equal(graph.sounds.edges.includes(effect.input), false);
    assert.equal(log.routing.length + log.plays.length, 0);
    await engine.dispose();
    assert.equal(effect.disposed, true);
});

test("failed initial pitch loading disables the saved effect without capturing or sending", async () => {
    const { engine, log } = fixture({ saved: { settings: { microphonePitchEnabled: true, microphonePitchSemitones: -4 }, assets: [], tracks: [], slots: [] },
        pitch: value => { if (value) throw new Error("Pitch loading failed"); } });
    await engine.initialize();
    await assert.rejects(engine.startMicrophone(), /Pitch loading failed/);
    await tick();
    assert.equal(engine.getSnapshot().settings.microphonePitchEnabled, false);
    assert.equal(log.saved.at(-1).settings.microphonePitchEnabled, false);
    assert.equal(log.captures.length + log.routing.length + log.plays.length, 0);
    await engine.dispose();
});

test("disabling during saved pitch preparation cannot later open the microphone or voice route", async () => {
    let resolvePitch;
    const pendingPitch = new Promise(resolve => { resolvePitch = resolve; });
    const { engine, log } = fixture({ saved: { settings: { microphonePitchEnabled: true, microphonePitchSemitones: 6 }, assets: [], tracks: [], slots: [] },
        pitch: value => value ? pendingPitch : undefined });
    await engine.initialize();
    const start = engine.startMicrophone();
    await tick();
    await engine.dispose();
    resolvePitch();
    await assert.rejects(start, /disabled/);
    assert.equal(log.captures.length + log.plays.length, 0);
    assert.equal(log.routing.some(route => route.enabled), false);
    assert(log.pitchEffects.every(effect => effect.disposed));
    assert(log.oscillators.every(oscillator => oscillator.stops === 1));
    assert(log.contexts.every(context => context.closed));
});

test("rapid pitch presets and Off cannot be overwritten by an older failed loader", async () => {
    let rejectOld;
    const pendingPitch = new Promise((_, reject) => { rejectOld = reject; });
    const { engine, log } = fixture({ pitch: value => value === -4 ? pendingPitch : undefined });
    await engine.initialize();
    await engine.startMicrophone();
    const first = engine.updateSettings({ microphonePitchEnabled: true, microphonePitchSemitones: -4 });
    await tick();
    await engine.updateSettings({ microphonePitchEnabled: true, microphonePitchSemitones: 4 });
    await engine.updateSettings({ microphonePitchEnabled: false });
    rejectOld(new Error("Old request failed"));
    await first;
    assert.equal(engine.getSnapshot().settings.microphonePitchEnabled, false);
    assert.equal(engine.getSnapshot().settings.microphonePitchSemitones, 4);
    assert.equal(log.saved.at(-1).settings.microphonePitchEnabled, false);
    assert.equal(log.saved.at(-1).settings.microphonePitchSemitones, 4);
    assert.equal(log.pitchEffects[0].applied, 0);
    assert.equal(log.captures.length, 1);
    assert.equal(log.routing.length, 0);
    await engine.dispose();
});

test("a failed current pitch intent preserves newer volume controls and disables only the effect", async () => {
    let rejectPitch;
    const pendingPitch = new Promise((_, reject) => { rejectPitch = reject; });
    const { engine, log } = fixture({ pitch: value => value === 4 ? pendingPitch : undefined });
    await engine.initialize();
    await engine.startMicrophone();
    const first = engine.updateSettings({ microphonePitchEnabled: true, microphonePitchSemitones: 4 });
    await tick();
    await engine.updateSettings({ microphoneVolume: 22 });
    rejectPitch(new Error("Current pitch failed"));
    await first;
    await tick();
    assert.equal(engine.getSnapshot().settings.microphonePitchEnabled, false);
    assert.equal(engine.getSnapshot().settings.microphoneVolume, 22);
    assert.match(engine.getSnapshot().error, /Current pitch failed/);
    assert.equal(log.saved.at(-1).settings.microphoneVolume, 22);
    await engine.dispose();
});

test("microphone constraint failure restores the previous pitch and normal noise settings", async () => {
    const { engine, log } = fixture({ applyConstraints: value => { if (value.noiseSuppression === false) throw new Error("Noise constraint failed"); } });
    await engine.initialize();
    await engine.startMicrophone();
    await assert.rejects(engine.updateSettings({ microphonePitchEnabled: true, microphonePitchSemitones: 6, noiseFilter: false }), /Noise constraint failed/);
    assert.equal(engine.getSnapshot().settings.microphonePitchEnabled, false);
    assert.equal(engine.getSnapshot().settings.noiseFilter, true);
    assert.equal(log.pitchEffects[0].applied, 0);
    assert.equal(engine.getSnapshot().microphoneReady, true);
    assert.equal(log.captures.length, 1);
    await engine.dispose();
});

test("live stereo and noise changes preserve device constraints and the complete microphone processing contract", async () => {
    const applied = [];
    const { engine, log } = fixture({ applyConstraints: value => applied.push(structuredClone(value)) });
    await engine.initialize();
    await engine.startMicrophone();
    const track = engine.microphoneStream.getAudioTracks()[0];
    const preserved = { deviceId: { exact: "physical-mic" }, sampleRate: { ideal: 48000 }, latency: { ideal: 0.01 } };
    track.constraints = { ...preserved, echoCancellation: false, autoGainControl: false, noiseSuppression: true, channelCount: { ideal: 1 } };
    await engine.updateSettings({ microphoneStereo: true });
    assert.deepEqual(applied[0], { ...preserved, echoCancellation: false, autoGainControl: false, noiseSuppression: true, channelCount: { ideal: 2 } });
    await engine.updateSettings({ noiseFilter: false });
    assert.deepEqual(applied[1], { ...preserved, echoCancellation: false, autoGainControl: false, noiseSuppression: false, channelCount: { ideal: 2 } });
    assert.equal(track.stopped, 0);
    assert.equal(log.captures.length, 1);
    assert.equal(log.routing.length + log.plays.length, 0);
    await engine.dispose();
});

test("a later monitor failure restores the complete previous microphone processing and device constraints", async () => {
    const applied = [];
    const { engine, log } = fixture({ applyConstraints: value => applied.push(structuredClone(value)) });
    await engine.initialize();
    await engine.startMicrophone();
    const track = engine.microphoneStream.getAudioTracks()[0];
    const preserved = { deviceId: { exact: "physical-mic" }, sampleRate: { exact: 48000 }, latency: { ideal: 0.01 } };
    track.constraints = { ...preserved, echoCancellation: false, autoGainControl: false, noiseSuppression: true, channelCount: { ideal: 1 } };
    engine.graph.monitorPlayer.play = async () => { throw new Error("Monitor playback failed"); };
    await assert.rejects(engine.updateSettings({ noiseFilter: false, microphoneStereo: true, monitor: true }), /Monitor playback failed/);
    assert.deepEqual(applied, [
        { ...preserved, echoCancellation: false, autoGainControl: false, noiseSuppression: false, channelCount: { ideal: 2 } },
        { ...preserved, echoCancellation: false, autoGainControl: false, noiseSuppression: true, channelCount: { ideal: 1 } }
    ]);
    assert.equal(engine.getSnapshot().settings.noiseFilter, true);
    assert.equal(engine.getSnapshot().settings.microphoneStereo, false);
    assert.equal(engine.getSnapshot().settings.monitor, false);
    assert.equal(track.stopped, 0);
    assert.equal(log.captures.length, 1);
    assert.equal(log.routing.length, 0);
    await engine.dispose();
});

test("unreadable live constraints reject capture-setting changes without applying defaults or restarting audio", async () => {
    let applications = 0;
    const { engine, log } = fixture({ applyConstraints: () => { applications++; } });
    await engine.initialize();
    await engine.startMicrophone();
    const track = engine.microphoneStream.getAudioTracks()[0];
    track.getConstraints = () => { throw new Error("Private device constraint details"); };
    await assert.rejects(engine.updateSettings({ noiseFilter: false, microphoneStereo: true }), /capture constraints could not be read/);
    assert.equal(applications, 0);
    assert.equal(engine.getSnapshot().settings.noiseFilter, true);
    assert.equal(engine.getSnapshot().settings.microphoneStereo, false);
    assert.equal(engine.getSnapshot().microphoneReady, true);
    assert.equal(engine.getSnapshot().error.includes("Private"), false);
    assert.equal(track.stopped, 0);
    assert.equal(log.captures.length, 1);
    assert.equal(log.routing.length + log.plays.length, 0);
    await engine.dispose();
});

test("late pitch processor errors disable pitch while preserving the microphone mute and existing voice route", async () => {
    const { engine, log } = fixture();
    await engine.initialize();
    await engine.setSending(true);
    await engine.updateSettings({ microphonePitchEnabled: true, microphonePitchSemitones: 6 });
    engine.setMicrophoneMuted(true);
    const routes = log.routing.length;
    log.pitchEffects[0].fail(new Error("Processor stopped"));
    await tick();
    const state = engine.getSnapshot();
    assert.equal(state.settings.microphonePitchEnabled, false);
    assert.equal(state.microphoneReady, true);
    assert.equal(state.microphoneMuted, true);
    assert.equal(state.sending, true);
    assert.equal(log.routing.length, routes);
    assert.equal(engine.graph.microphone.gain.value, 0);
    assert.match(state.error, /Processor stopped/);
    await engine.dispose();
});

test("microphone output boost changes the gain after compression and still respects microphone mute", async () => {
    const { engine } = fixture();
    await engine.initialize();
    await engine.startMicrophone();
    await engine.updateSettings({ inputGain: 36, loud: true, compressor: true, microphoneVolume: 100, microphoneOutputBoost: 0 });
    const { graph } = engine;
    const inputGain = graph.inputGain.gain.value;
    const ratio = graph.compressor.ratio.value;
    const master = graph.master.gain.value;
    assert.equal(graph.microphone.gain.value, 1);
    await engine.updateSettings({ microphoneOutputBoost: 12 });
    assert(Math.abs(graph.microphone.gain.value - 10 ** (12 / 20)) < 1e-10);
    assert.equal(graph.inputGain.gain.value, inputGain);
    assert.equal(graph.compressor.ratio.value, ratio);
    assert.equal(graph.master.gain.value, master);
    assert.equal(engine.getSnapshot().settings.limiter, true);
    engine.setMicrophoneMuted(true);
    assert.equal(graph.microphone.gain.value, 0);
    engine.setMicrophoneMuted(false);
    assert(Math.abs(graph.microphone.gain.value - 10 ** (12 / 20)) < 1e-10);
    await engine.dispose();
});

test("music volume supports explicit overdrive while preserving other levels and idle audio state", async () => {
    const { engine, log, cleanSettings } = fixture();
    await engine.initialize();
    assert.equal(cleanSettings({ musicVolume: 300 }).musicVolume, 300);
    assert.equal(cleanSettings({ musicVolume: 5000 }).musicVolume, 1000);
    assert.equal(cleanSettings({ musicVolume: NaN }).musicVolume, 0);
    await engine.updateSettings({ musicVolume: 1000 });
    assert.equal(log.saved.at(-1).settings.musicVolume, 1000);
    assert.equal(engine.getSnapshot().settings.microphoneVolume, 80);
    assert.equal(log.captures.length + log.plays.length + log.routing.length + log.contexts.length, 0);
    await engine.startMicrophone();
    assert.equal(engine.graph.music.gain.value, 10);
    await engine.updateSettings({ musicVolume: 25 });
    assert.equal(engine.graph.music.gain.value, 0.25);
    await engine.dispose();
});

test("processing controls persist independently without starting capture, playback or sending", async () => {
    const { engine, log } = fixture();
    await engine.initialize();
    const microphoneEq = [0, 0, 0, 0, 0, 9, 0, 0, 0, 0];
    const musicEq = [3, 2, 0, 0, -2, 0, 0, 0, 0, 0];
    await engine.updateSettings({ limiter: false, inputGain: 36, microphoneEqEnabled: true, microphoneEq,
        musicEqEnabled: true, musicEq, microphonePan: -100, microphoneStereo: true });
    microphoneEq[5] = -18;
    const snapshot = engine.getSnapshot();
    assert.equal(snapshot.settings.microphoneEq[5], 9);
    assert.equal(snapshot.settings.musicEq[0], 3);
    assert.equal(snapshot.settings.limiter, false);
    assert.equal(snapshot.settings.microphonePan, -100);
    assert.equal(log.saved.at(-1).settings.microphoneStereo, true);
    assert.equal(log.captures.length + log.plays.length + log.routing.length + log.contexts.length, 0);
    await engine.updateSettings({ microphoneEq: Array(10).fill(0), microphoneEqEnabled: false });
    assert.equal(engine.getSnapshot().settings.musicEq[0], 3);
    assert.equal(engine.getSnapshot().settings.musicEqEnabled, true);
    await engine.startMicrophone();
    assert.equal(log.captures[0].audio.channelCount.ideal, 2);
    await engine.updateSettings({ microphoneStereo: false });
    assert(log.tracks.some(track => track.constraints?.channelCount?.ideal === 1));
    await engine.dispose();
});

test("monitoring into the virtual output is rejected before playback", async () => {
    const { engine, log } = fixture(); await engine.initialize();
    await assert.rejects(engine.updateSettings({ monitorDeviceId: "cable-output", monitor: true }), /physical headphones/);
    assert.equal(log.plays.length, 0); await engine.dispose();
});

test("slot changes validate ownership, persist favorites and stop all pending pads", async () => {
    const { engine, log } = fixture(); await engine.initialize();
    assert.throws(() => engine.assignSlot(12, "sound-1"));
    assert.throws(() => engine.assignSlot(0, "missing"));
    engine.assignSlot(2, "sound-1"); engine.toggleFavorite("sound-1"); await tick();
    assert.equal(engine.getSnapshot().slots[2], "sound-1");
    assert.equal(engine.getSnapshot().sounds[0].favorite, true);
    assert.equal(log.saved.at(-1).assets[0].favorite, true);
    const play = engine.playSound("sound-1"); engine.stopAll(); await play;
    assert.equal(engine.getSnapshot().activeSoundIds.length, 0);
    assert(log.bufferSources.every(source => !source.starts || source.stops));
    await engine.dispose();
});

test("cancelled import resets busy without starting capture or playback", async () => {
    const { engine, log } = fixture(); await engine.initialize();
    await engine.importSounds(); await engine.importMusic();
    assert.equal(engine.getSnapshot().busy, false);
    assert.equal(log.captures.length + log.plays.length, 0);
    await engine.dispose();
});

test("online sound import validates, decodes, persists and fills the first empty pad without playing", async () => {
    const { engine, log } = fixture();
    await engine.initialize();
    const id = await engine.importOnlineSound("  Online bell  ", new Blob(["audio"], { type: "audio/mpeg" }));
    const sound = engine.getSnapshot().sounds.find(item => item.id === id);
    assert.equal(sound.name, "Online bell");
    assert.equal(sound.duration, 2);
    assert.equal(engine.getSnapshot().slots[0], "sound-1");
    assert.equal(engine.getSnapshot().slots[1], id);
    assert.equal(log.saved.at(-1).assets.find(item => item.id === id).blob.type, "audio/mpeg");
    assert.equal(log.decoded, 1);
    assert.equal(log.bufferSources.length + log.plays.length + log.captures.length + log.routing.length, 0);
    await engine.dispose();
});

test("online sound validation rejects non-audio content, oversized blobs and failed decoding without library changes", async () => {
    const { engine, log } = fixture({ decode: () => { throw new Error("Invalid encoded audio"); } });
    await engine.initialize();
    await assert.rejects(engine.importOnlineSound("Image", new Blob(["image"], { type: "image/png" })), /audio sound/);
    await assert.rejects(engine.importOnlineSound("", new Blob(["audio"], { type: "audio/mpeg" })), /name/);
    await assert.rejects(engine.importOnlineSound("Huge", new Blob([new Uint8Array(32 * 1024 * 1024 + 1)], { type: "audio/mpeg" })), /32 MB/);
    assert.equal(log.contexts.length, 0);
    await assert.rejects(engine.importOnlineSound("Broken", new Blob(["invalid"], { type: "application/octet-stream" })), /Invalid encoded audio/);
    assert.equal(engine.getSnapshot().sounds.length, 1);
    assert.equal(engine.getSnapshot().slots.filter(Boolean).length, 1);
    assert.equal(log.saved.length + log.plays.length + log.captures.length + log.routing.length, 0);
    assert.equal(engine.buffers.size, 0);
    await engine.dispose();
});

test("online preview reaches only monitoring, never persists, and releases its temporary source and cache on end", async () => {
    const { engine, log } = fixture();
    await engine.initialize();
    const slots = Array.from(engine.getSnapshot().slots);
    await engine.previewOnlineSound("Preview", new Blob(["audio"], { type: "audio/mpeg" }));
    const source = log.bufferSources[0];
    const { graph } = engine;
    const reaches = (node, target, seen = new Set()) => {
        if (node === target) return true;
        if (seen.has(node)) return false;
        seen.add(node);
        return (node.edges ?? []).some(next => reaches(next, target, seen));
    };
    assert.equal(source.starts, 1);
    assert.equal(source.edges[0], graph.previews);
    assert.equal(reaches(source, graph.monitorDestination), true);
    assert.equal(reaches(source, graph.voiceDestination), false);
    assert.equal(engine.getSnapshot().sounds.length, 1);
    assert.deepEqual(Array.from(engine.getSnapshot().slots), slots);
    assert.equal(log.saved.length + log.captures.length + log.routing.length, 0);
    assert.equal(log.sinks.at(-1), "headphones");
    assert.equal(engine.buffers.size, 1);
    source.onended();
    assert.equal(engine.soundSources.size + engine.buffers.size, 0);
    assert.equal(engine.getSnapshot().activeSoundIds.length, 0);
    await engine.dispose();
});

test("online import and preview reject non-finite duration and decoded audio beyond the cache budget", async () => {
    for (const decoded of [
        { duration: Infinity, sampleRate: 48000, numberOfChannels: 1, length: 96000 },
        { duration: 300, sampleRate: 48000, numberOfChannels: 2, length: 13 * 1024 * 1024 }
    ]) {
        const { engine, log } = fixture({ decode: () => decoded });
        await engine.initialize();
        const blob = new Blob(["audio"], { type: "audio/mpeg" });
        await assert.rejects(engine.importOnlineSound("Invalid", blob), /too large to decode/);
        await assert.rejects(engine.previewOnlineSound("Invalid", blob), /too large to decode/);
        assert.equal(engine.getSnapshot().sounds.length, 1);
        assert.equal(engine.buffers.size + engine.pendingSoundIds.size, 0);
        assert.equal(log.bufferSources.length + log.plays.length + log.captures.length + log.routing.length + log.saved.length, 0);
        await engine.dispose();
    }
});

test("online import enforces library capacity while previews remain temporary and bounded", async () => {
    const asset = id => ({ id, name: id, duration: 2, favorite: false, blob: new Blob(["audio"], { type: "audio/mpeg" }) });
    const { engine, log } = fixture({ saved: { settings: { monitorDeviceId: "headphones" }, assets: Array.from({ length: 128 }, (_, index) => asset(`asset-${index}`)), tracks: [], slots: [] } });
    await engine.initialize();
    await assert.rejects(engine.importOnlineSound("Overflow", new Blob(["audio"], { type: "audio/mpeg" })), /library is full/);
    assert.equal(log.decoded, 0);
    for (let index = 0; index < 12; index++) await engine.previewOnlineSound("Preview", new Blob(["audio"], { type: "audio/mpeg" }));
    await assert.rejects(engine.previewOnlineSound("Overflow", new Blob(["audio"], { type: "audio/mpeg" })), /Stop a playing sound/);
    assert.equal(engine.getSnapshot().sounds.length, 128);
    assert.equal(log.saved.length + log.captures.length + log.routing.length, 0);
    engine.stopAll();
    assert(log.bufferSources.every(source => source.stops === 1 && source.edges.length === 0));
    assert.equal(engine.soundSources.size + engine.buffers.size, 0);
    await engine.dispose();
});

test("Stop all cancels online preview decoding before monitor playback or source creation", async () => {
    let resolveDecode;
    const decoded = new Promise(resolve => { resolveDecode = resolve; });
    const { engine, log } = fixture({ decode: () => decoded });
    await engine.initialize();
    const preview = engine.previewOnlineSound("Pending", new Blob(["audio"], { type: "audio/mpeg" }));
    await tick();
    engine.stopAll();
    resolveDecode({ duration: 2, sampleRate: 48000, numberOfChannels: 1, length: 96000 });
    await preview;
    assert.equal(log.bufferSources.length + log.plays.length + log.captures.length + log.routing.length + log.saved.length, 0);
    assert.equal(engine.buffers.size + engine.pendingSoundIds.size, 0);
    await engine.dispose();
});

test("disabling during online preview decode rejects and cleans the pending temporary buffer", async () => {
    let resolveDecode;
    const decoded = new Promise(resolve => { resolveDecode = resolve; });
    const { engine, log } = fixture({ decode: () => decoded });
    await engine.initialize();
    const preview = engine.previewOnlineSound("Pending", new Blob(["audio"], { type: "audio/mpeg" }));
    await tick();
    const dispose = engine.dispose();
    resolveDecode({ duration: 2, sampleRate: 48000, numberOfChannels: 1, length: 96000 });
    await assert.rejects(preview, /disabled/);
    await dispose;
    assert.equal(log.bufferSources.length + log.plays.length + log.captures.length + log.saved.length, 0);
    assert.equal(engine.buffers.size + engine.pendingSoundIds.size, 0);
    assert(log.contexts.every(context => context.closed));
});

test("corrupt saved entries are excluded and all twelve slots remain usable", async () => {
    const { engine } = fixture({ saved: { settings: {}, assets: [{ id: "bad", name: "Broken", blob: "not a blob", duration: 1 }], tracks: [], slots: ["bad"] } });
    await engine.initialize(); assert.equal(engine.getSnapshot().sounds.length, 0);
    assert.equal(engine.getSnapshot().slots.length, 12); assert(engine.getSnapshot().slots.every(value => value === null));
    await engine.dispose();
});

test("peak ceiling is finite, monotonic and below full scale across the full transfer curve", () => {
    const curve = dsp.limiterCurve(); assert.equal(curve.length, 65537);
    for (let index = 0; index < curve.length; index++) {
        assert(Number.isFinite(curve[index])); assert(Math.abs(curve[index]) <= dsp.PEAK_CEILING + 1e-7);
        if (index) assert(curve[index] >= curve[index - 1]);
    }
    assert(dsp.PEAK_CEILING < 1); assert.equal(curve[32768], 0);
});

test("gain conversion, waveform meters and empty audio are numerically stable", () => {
    assert.equal(dsp.volumeGain(150), 1); assert.equal(dsp.volumeGain(-3), 0);
    assert.equal(dsp.decibelGain(0), 1); assert(Math.abs(dsp.decibelGain(6) - 1.995262) < 1e-5);
    assert.equal(dsp.samplePeak(new Float32Array()), 0); assert.equal(dsp.sampleRms(new Float32Array()), 0);
    assert.equal(dsp.samplePeak(new Float32Array([-0.5, 0.25])), 0.5);
    assert(Math.abs(dsp.sampleRms(new Float32Array([0.5, -0.5])) - 0.5) < 1e-7);
});

test("long music import reads metadata without decoding the track, capture or playback", async () => {
    const { engine, log } = fixture({ musicDuration: 720, files: [new File(["test"], "Long music.wav", { type: "audio/wav" })] });
    await engine.initialize(); await engine.importMusic();
    assert.equal(engine.getSnapshot().tracks[0].duration, 720);
    assert.equal(log.decoded, 0); assert.equal(log.contexts.length, 0);
    assert.equal(log.captures.length + log.plays.length, 0);
    assert.equal(engine.getSnapshot().musicPlaying, false);
    assert.deepEqual(log.urls, log.revoked);
    await engine.dispose();
});

test("streamed music seek and pause/resume retain position without loading a decoded sound buffer", async () => {
    const { engine, log } = fixture({ musicDuration: 720, files: [new File(["test"], "Long music.mp3", { type: "audio/mpeg" })] });
    await engine.initialize(); await engine.importMusic(); await engine.toggleMusic();
    assert.equal(engine.getSnapshot().musicPlaying, true);
    engine.seekMusic(340); assert.equal(engine.getSnapshot().musicTime, 340);
    await engine.toggleMusic(); assert.equal(engine.getSnapshot().musicPlaying, false);
    assert.equal(engine.getSnapshot().musicTime, 340);
    await engine.toggleMusic(); assert.equal(engine.getSnapshot().musicPlaying, true);
    assert.equal(log.decoded, 0); assert.equal(log.captures.length, 0);
    engine.stopAll(); assert.equal(engine.getSnapshot().musicPlaying, false);
    assert.equal(engine.getSnapshot().musicTime, 0);
    await engine.dispose(); assert(log.urls.every(url => log.revoked.includes(url)));
});

test("changing queued music releases the previous media URL and creates no microphone capture", async () => {
    const { engine, log } = fixture({ files: [new File(["one"], "One.mp3", { type: "audio/mpeg" }), new File(["two"], "Two.mp3", { type: "audio/mpeg" })] });
    await engine.initialize(); await engine.importMusic(); await engine.toggleMusic();
    const before = engine.getSnapshot().currentTrackId; await engine.nextTrack();
    assert.notEqual(engine.getSnapshot().currentTrackId, before);
    assert.equal(engine.getSnapshot().musicPlaying, true);
    assert.equal(log.decoded, 0); assert.equal(log.captures.length, 0);
    await engine.dispose(); assert(log.urls.every(url => log.revoked.includes(url)));
});

test("unreadable music fails visibly and releases its metadata URL", async () => {
    const { engine, log } = fixture({ invalidMusic: true, files: [new File(["broken"], "Broken.mp3", { type: "audio/mpeg" })] });
    await engine.initialize(); await assert.rejects(engine.importMusic(), /could not be read/);
    assert.equal(engine.getSnapshot().tracks.length, 0);
    assert.equal(engine.getSnapshot().busy, false);
    assert.match(engine.getSnapshot().error, /could not be read/);
    assert.deepEqual(log.urls, log.revoked); assert.equal(log.plays.length, 0);
    await engine.dispose();
});

test("non-finite music duration is rejected instead of creating an unseekable queue item", async () => {
    const { engine, log } = fixture({ musicDuration: Infinity, files: [new File(["live"], "Infinite.ogg", { type: "audio/ogg" })] });
    await engine.initialize(); await assert.rejects(engine.importMusic(), /finite duration/);
    assert.equal(engine.getSnapshot().tracks.length, 0); assert.deepEqual(log.urls, log.revoked);
    await engine.dispose();
});

test("disabling cancels pending metadata loading and releases its URL without awaiting the timeout", async () => {
    const { engine, log } = fixture({ pendingMetadata: true, files: [new File(["pending"], "Pending.mp3", { type: "audio/mpeg" })] });
    await engine.initialize(); const importing = engine.importMusic();
    const rejected = assert.rejects(importing, /cancelled/); await tick();
    await engine.dispose(); await rejected;
    assert.deepEqual(log.urls, log.revoked); assert.equal(log.captures.length + log.plays.length, 0);
});

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { daveFixture, fixture, proof } from "./fixture-loader.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(import.meta.url);
const ts = require("typescript");
const source = readFileSync(join(root, "src/moggcordplugins/soundboardStudio.desktop/driverless.ts"), "utf8");
const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;

class Track {
    kind = "audio";
    id = "PRIVATE_TRACK_IDENTIFIER";
    readyState = "live";
    enabled = true;
    channelCount = 2;
    getSettings() { return { channelCount: this.channelCount, sampleRate: 48_000, deviceId: "PRIVATE_DEVICE_IDENTIFIER" }; }
    clone() { const track = new Track(); track.cloned = true; return track; }
    stop() { this.readyState = "ended"; }
}

class Stream {
    constructor(tracks = []) { this.tracks = tracks; }
    getTracks() { return this.tracks; }
    getAudioTracks() { return this.tracks.filter(track => track.kind === "audio"); }
    getVideoTracks() { return this.tracks.filter(track => track.kind === "video"); }
}

class BrowserEngine {
    static soundboardStudioDriverlessReady = true;
    connections = new Set();
    dave = null;
    maxSupportedProtocolVersion = null;
}

class NativeEngine {
    connections = new Set();
    async fetchAsyncResources(options) { this.options = options; }
    getSupportedSecureFramesProtocolVersion() { return 1; }
}

function methodSource(contents, name) {
    const text = `({${contents}})`;
    const ast = ts.createSourceFile("fixture.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    let result;
    function visit(node) {
        if (ts.isMethodDeclaration(node) && node.name?.getText(ast) === name) result = node.getText(ast);
        ts.forEachChild(node, visit);
    }
    visit(ast);
    assert.ok(result);
    return result;
}

function classSource(contents, name) {
    const text = `({${contents}})`;
    const ast = ts.createSourceFile("fixture.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    let result;
    function visit(node) {
        if (ts.isClassDeclaration(node) && node.name?.text === name) result = node.getText(ast);
        ts.forEachChild(node, visit);
    }
    visit(ast);
    assert.ok(result);
    return result;
}

function harness({ krisp = false, storeReady = true, resourceTimeout = 15_000 } = {}) {
    const state = {
        engine: new BrowserEngine(), captures: [], filters: [], warnings: [], logs: [], captureGate: undefined,
        moduleVersion: 1, moduleGate: undefined, moduleError: undefined, chunkRequests: [], fallback: [],
        rejectMixedAdoption: false, adoptionDelay: 0, vadTimers: new Set(), vadLevel: -90
    };
    const module = { exports: {} };
    const common = {
        MediaEngineStore: { getMediaEngine: () => state.engine },
        UserStore: { getCurrentUser: () => ({ id: "self" }) }
    };
    const capture = {
        async acquire() {
            if (state.captureGate) await state.captureGate;
            const stream = new Stream([new Track()]);
            state.captures.push(stream);
            return stream;
        },
        release(stream) { stream.getTracks().forEach(track => track.stop()); }
    };
    const filterFactory = {
        async createNoiseFilter() {
            const callbacks = new Map();
            const filter = {
                disposed: false,
                addEventListener(name, callback) { callbacks.set(name, callback); },
                connect(value) { return value; },
                enable() {},
                dispose() { this.disposed = true; callbacks.get("dispose")?.(); }
            };
            state.filters.push(filter);
            return filter;
        }
    };
    const dave = { MaxSupportedProtocolVersion: () => state.moduleVersion, TransientKeys: class {} };
    const loader = id => {
        assert.equal(id, 882566);
        return { async DaveModuleFactory() {
            if (state.moduleGate) await state.moduleGate;
            if (state.moduleError) throw state.moduleError;
            return dave;
        } };
    };
    loader.e = async id => { state.chunkRequests.push(id); };
    const context = vm.createContext({
        module, exports: module.exports, MediaStream: Stream, AudioContext: class {},
        RTCPeerConnection: class { addTransceiver() {} }, RTCRtpSender: class { createEncodedStreams() {} },
        Worker: class {}, crypto: { subtle: {} }, WebAssembly: {}, crossOriginIsolated: false,
        Set, WeakSet, WeakMap, Reflect, Promise, Error, Date, clearTimeout,
        R: { EventEmitter }, b: { TB: { VOICE_ACTIVITY: "voice-activity", PUSH_TO_TALK: "push-to-talk" } },
        window: {
            setInterval(callback) { const timer = { callback }; state.vadTimers.add(timer); return timer; },
            setTimeout, clearTimeout
        },
        clearInterval(timer) { state.vadTimers.delete(timer); },
        setTimeout: (callback, delay) => setTimeout(callback, delay === 15_000 ? resourceTimeout : delay),
        require(name) {
            if (name === "@utils/Logger") return { Logger: class {
                warn(message) { state.warnings.push(message); }
                info(...values) { state.logs.push(values); }
            } };
            if (name === "@webpack/common") return common;
            throw new Error(`Unexpected dependency ${name}`);
        },
        G: async () => [{ id: "physical" }], H: capture, i: Promise.resolve(filterFactory),
        V: { error() {} }, B: { xe: {} },
        n: loader, ez: () => true, eW: null, eY: null, eK: null, e$: {},
        eX() { assert.ok(context.eY); return context.eK ??= new context.eY.TransientKeys(); },
        ej: { info() {}, error() {} }, ti: { info() {}, error() {} }
    });
    vm.runInContext(compiled, context);
    const api = module.exports;
    context.bridge = api;
    state.engine.fetchAsyncResources = vm.runInContext(`({${methodSource(fixture.browser, "fetchAsyncResources")}}).fetchAsyncResources`, context);
    state.engine.getSupportedSecureFramesProtocolVersion = vm.runInContext(`({${methodSource(fixture.browser, "getSupportedSecureFramesProtocolVersion")}}).getSupportedSecureFramesProtocolVersion`, context);
    if (storeReady) api.markDaveStoreReady();
    const fallback = reason => state.fallback.push(reason);
    const ready = () => api.prepareVoiceResources(state.engine, { fetchDave: false }, fallback);
    const captureHook = api.driverlessPatches[1].replacement[2];
    const patchedEnable = fixture.audioEnable.replace(canonicalize(captureHook.match), captureHook.replace.replaceAll("$self", "bridge"));
    const actualEnable = vm.runInContext(`({${patchedEnable}}).enable`, context);
    let actualBrowser = fixture.browser;
    for (const replacement of api.driverlessPatches[1].replacement)
        actualBrowser = actualBrowser.replace(canonicalize(replacement.match), replacement.replace.replaceAll("$self", "bridge"));
    context.F = vm.runInContext(`(${classSource(actualBrowser, "F")})`, context);
    const ActualAudioInput = vm.runInContext(`(${classSource(actualBrowser, "j")})`, context);
    function voice(userId = "self", voiceContext = "default", actualVad = false) {
        let connection;
        const adopt = stream => {
            const track = stream.getAudioTracks()[0];
            if (state.rejectMixedAdoption && track.cloned) return;
            if (state.adoptionDelay) setTimeout(() => { connection.audioTransceiver.sender.track = track; }, state.adoptionDelay);
            else queueMicrotask(() => { connection.audioTransceiver.sender.track = track; });
        };
        const audioContext = {
            createMediaStreamSource() { return { connect() {}, disconnect() {} }; },
            createMediaStreamDestination() { return { stream: new Stream([new Track()]) }; },
            createAnalyser() { return { getFloatFrequencyData(values) { values.fill(state.vadLevel); } }; }
        };
        const input = actualVad ? new ActualAudioInput(audioContext) : {
            context: audioContext, enable: actualEnable, updateMode() {},
            updateAudioTracks() { this.stream.getAudioTracks().forEach(track => { track.enabled = !this._mute; }); },
            emit(event, stream) { if (event === "stream") adopt(stream); }
        };
        Object.assign(input, { sourceId: "physical", destroyed: false, _noiseCancellation: krisp, _mute: false,
            _echoCancellation: true, _noiseSuppression: false, _automaticGainControl: false });
        if (actualVad) input.on("stream", adopt);
        connection = {
            context: voiceContext, userId, input: { audio: input }, audioTransceiver: { sender: { track: null }, mid: "own-audio" },
            daveSessionManager: { currentEncryptorProtocolVersion: 1 }
        };
        connection.pc = { getTransceivers: () => [connection.audioTransceiver] };
        api.registerVoiceInput(input, connection);
        state.engine.connections.add(connection);
        return { input, connection };
    }
    return { state, api, voice, ready, fallback, context };
}

function canonicalize(regex) {
    return new RegExp(regex.source.replaceAll(/\\i/g, "(?:[A-Za-z_$][\\w$]*)"), regex.flags);
}

function runVad(state, frames = 12) {
    for (let frame = 0; frame < frames; frame++)
        for (const timer of Array.from(state.vadTimers)) timer.callback();
}

test("the actual Stable source fixtures retain their verified hashes and capture ownership", () => {
    assert.equal(fixture.sha256, "738c2dd294de17724f70c0757060abd49d6d1954cdfd2fa508f61af848b69198");
    for (const name of ["factory", "browser"])
        assert.equal(createHash("sha256").update(fixture[name]).digest("hex"), proof.modules[name].sha256);
    const beforeAcquire = fixture.audioEnable.slice(0, fixture.audioEnable.indexOf("H.acquire"));
    assert.ok(beforeAcquire.includes("H.release(this.stream)"));
    assert.ok(!beforeAcquire.includes("return"));
    assert.ok(fixture.audioEnable.includes('addEventListener("dispose",t=>{H.release(e)})'));
    assert.equal(daveFixture.sha256, fixture.sha256);
    assert.equal(createHash("sha256").update(daveFixture.modules[24898]).digest("hex"), "96bff26c92f883d68fe655f9f23b59ebe8f7a0c8d0b73c207439992c49fd77db");
    assert.equal(createHash("sha256").update(daveFixture.modules[574381]).digest("hex"), "1b00abbf7600f85b5503306d1b4d28e3bd6e237a0a5aff7096dbccefad3ba80b");
    assert.equal(createHash("sha256").update(daveFixture.modules[396574]).digest("hex"), "df4888f07f6e22e3d199cde227fe95608d79a23a1a4bdda112062d9ea550bcdf");
});

test("actual low-level VAD preserves quiet mixed audio only after sender adoption and returns to ordinary detection when Send is off", async () => {
    const { state, api, voice, ready } = harness();
    await ready();
    const { input, connection } = voice("self", "default", true);
    await input.enable();
    runVad(state);
    assert.equal(input.speaking, false, "the actual upstream detector must classify the controlled -90 dB input as silent");
    assert.equal(api.mixedVoiceActivity(input, false), false);
    const mixed = new Stream([new Track()]);
    await api.setDiscordMixedInput(true, mixed);
    assert.equal(connection.audioTransceiver.sender.track, input.stream.getAudioTracks()[0]);
    const levels = [];
    input.on("voiceactivity", level => levels.push(level));
    runVad(state);
    assert.equal(input.speaking, true, "explicit adopted mixed voice stays open despite the upstream speech threshold");
    assert(levels.every(level => level === -90), "the actual detector result is still reported without fabricating a loud signal");
    const adopted = connection.audioTransceiver.sender.track;
    connection.audioTransceiver.sender.track = new Track();
    runVad(state);
    assert.equal(input.speaking, false, "a replacement not adopted by the actual sender cannot force speaking");
    connection.audioTransceiver.sender.track = adopted;
    runVad(state);
    assert.equal(input.speaking, true);
    connection.daveSessionManager.currentEncryptorProtocolVersion = 0;
    runVad(state);
    assert.equal(input.speaking, false, "an unready encrypted connection keeps normal detection");
    connection.daveSessionManager.currentEncryptorProtocolVersion = 1;
    await api.setDiscordMixedInput(false);
    runVad(state);
    assert.equal(input.speaking, false);
    assert.equal(api.mixedVoiceActivity(input, false), false);
    assert.equal(mixed.getAudioTracks()[0].readyState, "live");
    input.destroy();
    assert.equal(state.vadTimers.size, 0);
});

test("actual upstream mute and push-to-talk remain authoritative while quiet mixed voice is enabled", async () => {
    const { state, api, voice, ready } = harness();
    await ready();
    const { input } = voice("self", "default", true);
    const mixed = new Stream([new Track()]);
    await api.setDiscordMixedInput(true, mixed);
    runVad(state);
    assert.equal(input.speaking, true);
    input.mute = true;
    runVad(state);
    assert.equal(input.speaking, false);
    assert.equal(input.stream.getAudioTracks()[0].enabled, false);
    assert.equal(mixed.getAudioTracks()[0].enabled, true);
    input.mute = false;
    runVad(state);
    assert.equal(input.speaking, true);
    input.setMode("push-to-talk", { delay: 0, threshold: -40 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.vadTimers.size, 0, "PTT does not install a voice-activity callback");
    assert.equal(input.speaking, false);
    input.setPTTActive(true);
    assert.equal(input.speaking, true);
    input.setPTTActive(false);
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(input.speaking, false, "releasing PTT still closes speaking");
    input.mute = true;
    input.setPTTActive(true);
    assert.equal(input.speaking, false, "PTT cannot undo the user's mute");
    await api.setDiscordMixedInput(false);
    input.destroy();
});

test("actual VAD callbacks for other users, screenshare and detached inputs retain their original threshold", async () => {
    const { state, api, voice, ready } = harness();
    await ready();
    const own = voice("self", "default", true);
    const other = voice("other", "default", true);
    const screenshare = voice("self", "stream", true);
    await other.input.enable();
    await screenshare.input.enable();
    await api.setDiscordMixedInput(true, new Stream([new Track()]));
    runVad(state);
    assert.equal(own.input.speaking, true);
    assert.equal(other.input.speaking, false);
    assert.equal(screenshare.input.speaking, false);
    state.engine.connections.delete(own.connection);
    runVad(state);
    assert.equal(own.input.speaking, false);
    await api.setDiscordMixedInput(false);
    own.input.destroy(); other.input.destroy(); screenshare.input.destroy();
    assert.equal(state.vadTimers.size, 0);
});

test("every patch matches the actual Stable modules exactly once and parses after replacement", () => {
    const { api } = harness();
    for (const [index, patch] of api.driverlessPatches.entries()) {
        let contents = index === 0 ? fixture.factory : index === 1 ? fixture.browser : daveFixture.modules[24898];
        assert.ok(contents.includes(patch.find));
        for (const replacement of Array.isArray(patch.replacement) ? patch.replacement : [patch.replacement]) {
            const regex = canonicalize(replacement.match);
            assert.equal(Array.from(contents.matchAll(new RegExp(regex.source, "g"))).length, 1);
            contents = contents.replace(regex, replacement.replace.replaceAll("$self", "bridge"));
        }
        const ast = ts.createSourceFile("module.js", `({${contents}})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
        assert.equal(ast.parseDiagnostics.length, 0);
    }
});

test("missing capture hook prevents group compatibility and preserves native preference", () => {
    const { api } = harness();
    const patch = api.driverlessPatches[1];
    const mutated = fixture.browser.replace("return this.updateMode(),this.updateAudioTracks(),", "return this.changedMode(),this.updateAudioTracks(),");
    assert.ok(patch.group);
    assert.ok(patch.replacement.some(replacement => !canonicalize(replacement.match).test(mutated)));
    assert.deepEqual(Array.from(api.browserFirst("native", "web", () => class {})), ["native", "web"]);
    assert.deepEqual(Array.from(api.browserFirst("native", "web", () => BrowserEngine)), ["web", "native"]);
});

test("a missing stereo negotiation anchor invalidates the same browser compatibility group", () => {
    const { api } = harness();
    const patch = api.driverlessPatches[1];
    const mutated = fixture.browser.replace("Failed to set remote answer:", "Changed remote-answer log:");
    assert.ok(patch.group);
    assert.ok(patch.replacement.some(replacement => !canonicalize(replacement.match).test(mutated)));
    assert.deepEqual(Array.from(api.browserFirst("native", "web", () => class {})), ["native", "web"]);
});

test("the actual patched factory executes with Discord's full plugin reference after return", () => {
    const { api } = harness();
    const patch = api.driverlessPatches[0].replacement;
    const reference = "Vencord.Plugins.plugins.SoundboardStudio";
    const patched = fixture.factory.replace(canonicalize(patch.match), patch.replace.replaceAll("$self", reference));
    assert.ok(!patched.includes("returnVencord"));
    assert.ok(patched.includes(`return ${reference}.browserFirst`));
    class Native { static supported() { return true; } }
    class Browser extends BrowserEngine { static supported() { return true; } }
    class Dummy { static supported() { return true; } }
    const dependencies = new Map([
        [904986, { y: {} }], [651139, { b: {} }],
        [731854, { Ku: { NATIVE: "native", WEBRTC: "web", DUMMY: "dummy" }, x: {} }],
        [322947, { A: Native }], [510098, { A: Browser }], [432351, { A: Dummy }]
    ]);
    const load = id => {
        assert.ok(dependencies.has(id));
        return dependencies.get(id);
    };
    load.d = (target, getters, values) => {
        for (const [key, get] of Object.entries(getters)) Object.defineProperty(target, key, { get });
        Object.assign(target, values);
    };
    function evaluate(contents) {
        const factory = vm.runInNewContext(`({${contents}})[205693]`, {
            Vencord: { Plugins: { plugins: { SoundboardStudio: api } } }
        });
        const exports = {};
        factory({}, exports, load);
        return exports;
    }
    const exports = evaluate(patched);
    assert.equal(exports.WI(), "web");
    assert.ok(exports.hB(exports.WI()) instanceof Browser);
    class UnmarkedBrowser extends Browser { static soundboardStudioDriverlessReady = false; }
    dependencies.set(510098, { A: UnmarkedBrowser });
    assert.equal(evaluate(patched).WI(), "native");
    const broken = patched.replace(`return ${reference}`, `return${reference}`);
    assert.throws(() => evaluate(broken).WI(), /returnVencord/);
});

test("the actual Store construction marker runs before factory selection and missing Store patches preserve native", () => {
    const { api, context } = harness({ storeReady: false });
    assert.deepEqual(Array.from(api.browserFirst("native", "web", () => BrowserEngine)), ["native", "web"]);
    const patch = api.driverlessPatches[2];
    const assignment = daveFixture.modules[24898].match(canonicalize(patch.replacement[0].match))[0];
    context.b = {
        hB: value => value,
        WI: () => api.browserFirst("native", "web", () => BrowserEngine)[0]
    };
    const patched = assignment.replace(canonicalize(patch.replacement[0].match), patch.replacement[0].replace.replaceAll("$self", "bridge"));
    assert.equal(vm.runInContext(`let ${patched};e9`, context), "web");
    const mutated = daveFixture.modules[24898].replace("fetchAsyncResources(){let e={fetchDave:", "fetchChangedResources(){let e={fetchDave:");
    assert.ok(patch.group);
    assert.ok(patch.replacement.some(replacement => !canonicalize(replacement.match).test(mutated)));
});

test("missing encoded transform capability preserves native before loading or signaling browser voice", () => {
    const { api, context, state } = harness();
    context.RTCRtpSender = undefined;
    let loaded = false;
    assert.deepEqual(Array.from(api.browserFirst("native", "web", () => { loaded = true; return BrowserEngine; })), ["native", "web"]);
    assert.equal(loaded, false);
    const diagnostics = state.logs.at(-1);
    assert.equal(diagnostics[0], "Keeping native voice");
    assert.ok(Object.values(diagnostics[1]).every(value => typeof value === "boolean"));
});

test("actual Store wrappers initialize official DAVE despite the desktop WEB-only predicate and return the real version", async () => {
    const { api, state, context, fallback } = harness();
    await state.engine.fetchAsyncResources({ fetchDave: false });
    assert.equal(state.engine.getSupportedSecureFramesProtocolVersion(), 0);
    assert.equal(state.engine.dave, null);
    let store = daveFixture.modules[24898];
    for (const replacement of api.driverlessPatches[2].replacement)
        store = store.replace(canonicalize(replacement.match), replacement.replace.replaceAll("$self", "bridge"));
    api.fallbackToNativeVoice = fallback;
    context.e9 = state.engine;
    context.p = { HZ: () => false };
    const fetch = vm.runInContext(`({${methodSource(store, "fetchAsyncResources")}}).fetchAsyncResources`, context);
    const getVersion = vm.runInContext(`({${methodSource(store, "getSupportedSecureFramesProtocolVersion")}}).getSupportedSecureFramesProtocolVersion`, context);
    await fetch();
    assert.equal(getVersion(), 1);
    assert.equal(state.engine.dave.MaxSupportedProtocolVersion(), 1);
    assert.deepEqual(state.chunkRequests, [95625, 174086, 563197, 218269, 483083]);
    assert.equal(state.fallback.length, 0);
});

test("native resources and protocol values remain unchanged", async () => {
    const { api, fallback, state } = harness();
    const native = new NativeEngine();
    const options = { fetchDave: false, other: "unchanged" };
    await api.prepareVoiceResources(native, options, fallback);
    assert.equal(native.options, options);
    native.getSupportedSecureFramesProtocolVersion = () => 0;
    assert.equal(api.getDaveProtocolVersion(native, fallback), 0);
    assert.equal(state.fallback.length, 0);
});

test("DAVE loading is awaited and a second false resource request cannot reset a ready engine", async () => {
    const { api, state, ready, fallback } = harness();
    let release;
    state.moduleGate = new Promise(resolve => { release = resolve; });
    let resolved = false;
    const loading = ready().then(() => { resolved = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resolved, false);
    assert.equal(state.engine.dave, null);
    release();
    await loading;
    assert.equal(api.getDaveProtocolVersion(state.engine, fallback), 1);
    await api.prepareVoiceResources(state.engine, { fetchDave: false }, fallback);
    assert.equal(api.getDaveProtocolVersion(state.engine, fallback), 1);
    assert.equal(state.chunkRequests.length, 5);
});

test("failed or zero-version DAVE initialization requests native recovery once and never advertises a protocol", async () => {
    for (const zeroVersion of [false, true]) {
        const { api, state, ready, fallback } = harness();
        if (zeroVersion) state.moduleVersion = 0;
        else state.moduleError = new Error("fixture loader failure");
        await assert.rejects(ready());
        assert.equal(state.fallback.length, 1);
        assert.throws(() => api.getDaveProtocolVersion(state.engine, fallback), /not ready/);
        assert.equal(state.fallback.length, 1);
        assert.equal(state.captures.length, 0);
    }
});

test("DAVE timeout cannot later become ready or advertise a late result", async () => {
    const { api, state, ready, fallback } = harness({ resourceTimeout: 25 });
    let release;
    state.moduleGate = new Promise(resolve => { release = resolve; });
    await assert.rejects(ready(), /timed out/);
    assert.equal(state.fallback.length, 1);
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.engine.getSupportedSecureFramesProtocolVersion(), 1);
    assert.throws(() => api.getDaveProtocolVersion(state.engine, fallback), /not ready/);
    assert.equal(state.fallback.length, 1);
});

test("actual encryption worker error hooks revoke readiness and request native recovery", async () => {
    const { api, state, ready, fallback, context } = harness();
    await ready();
    api.fallbackToNativeVoice = fallback;
    const worker = {};
    context.e = worker;
    const logger = { error() {} };
    for (const replacement of api.driverlessPatches[1].replacement.slice(3, 5)) {
        const original = fixture.browser.match(canonicalize(replacement.match))[0];
        const patched = original.replace(canonicalize(replacement.match), replacement.replace.replaceAll("$self", "bridge"));
        vm.runInContext(`(function(){${patched}}}).call({logger:testWorkerLogger})`, Object.assign(context, { testWorkerLogger: logger }));
    }
    worker.onerror(new Error("fixture worker load failure"));
    assert.equal(state.fallback.length, 1);
    assert.throws(() => api.getDaveProtocolVersion(state.engine, fallback), /not ready/);
    worker.onmessageerror(new Error("fixture worker message failure"));
    assert.equal(state.fallback.length, 1);
});

test("Send waits for actual sender adoption and rejects connections whose encryptor is not ready", async () => {
    const { api, state, voice, ready } = harness();
    await ready();
    const { input, connection } = voice();
    const mix = new Stream([new Track()]);
    connection.daveSessionManager.currentEncryptorProtocolVersion = 0;
    await assert.rejects(api.setDiscordMixedInput(true, mix), /encrypted voice connection/);
    assert.equal(state.captures.length, 0);
    connection.daveSessionManager.currentEncryptorProtocolVersion = 1;
    state.adoptionDelay = 65;
    const sending = api.setDiscordMixedInput(true, mix);
    let resolved = false;
    sending.then(() => { resolved = true; });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(resolved, false);
    await sending;
    assert.equal(connection.audioTransceiver.sender.track, input.stream.getAudioTracks()[0]);
});

test("rejected mixed sender adoption restores the ordinary microphone without stopping the mixer", async () => {
    const { api, state, voice, ready } = harness();
    await ready();
    const { input, connection } = voice();
    const mix = new Stream([new Track()]);
    state.rejectMixedAdoption = true;
    await assert.rejects(api.setDiscordMixedInput(true, mix), /did not adopt/);
    assert.equal(state.captures.length, 2);
    assert.equal(input.stream.getAudioTracks()[0].cloned, undefined);
    assert.equal(input.stream.getAudioTracks()[0].readyState, "live");
    assert.equal(connection.audioTransceiver.sender.track, input.stream.getAudioTracks()[0]);
    assert.equal(mix.getAudioTracks()[0].readyState, "live");
    const captures = state.captures.length;
    await api.stopDriverless();
    assert.equal(state.captures.length, captures);
});

const stereoFixtureLines = [
    "v=0", "o=- 123 1 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=group:BUNDLE own-audio camera remote-audio",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111 0", "a=mid:own-audio", "a=sendrecv",
    "a=ice-ufrag:fixture-ufrag", "a=ice-pwd:fixture-pwd", "a=fingerprint:sha-256 fixture-fingerprint", "a=setup:actpass",
    "a=rtpmap:111 opus/48000/2", "a=fmtp:111 minptime=10;useinbandfec=1;stereo=0;sprop-stereo=0;usedtx=1",
    "a=rtpmap:0 PCMU/8000", "a=extmap:1 urn:ietf:params:rtp-hdrext:ssrc-audio-level", "a=x-dave-fixture:unchanged",
    "m=video 9 UDP/TLS/RTP/SAVPF 96", "a=mid:camera", "a=rtpmap:96 VP8/90000", "a=fingerprint:sha-256 fixture-video",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=mid:remote-audio", "a=recvonly", "a=rtpmap:111 opus/48000/2",
    "a=fmtp:111 minptime=10;useinbandfec=1;stereo=0", "a=fingerprint:sha-256 fixture-remote", ""
];

test("stereo preferences alter only the owned Opus fmtp and preserve all other SDP and media sections byte for byte", async () => {
    const { api, voice, ready } = harness();
    await ready();
    const { connection } = voice();
    connection.daveSessionManager.currentEncryptorProtocolVersion = 0;
    assert.equal(api.shouldUseStereo(connection), true);
    for (const separator of ["\r\n", "\n"]) {
        const sdp = stereoFixtureLines.join(separator);
        const updated = api.stereoOffer(connection, sdp);
        const expected = stereoFixtureLines.map(line => line === "a=fmtp:111 minptime=10;useinbandfec=1;stereo=0;sprop-stereo=0;usedtx=1"
            ? "a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1;stereo=1;sprop-stereo=1" : line).join(separator);
        assert.equal(updated, expected);
        assert.equal(api.stereoOffer(connection, updated), updated);
    }
});

test("stereo is scoped to current owned default voice and never changes other users, streams or unready DAVE", async () => {
    const { api, voice, ready, state } = harness();
    await ready();
    const sdp = stereoFixtureLines.join("\r\n");
    const own = voice();
    for (const other of [voice("other"), voice("self", "stream"), { connection: { ...own.connection } }])
        assert.equal(api.stereoOffer(other.connection, sdp), sdp);
    assert.notEqual(api.stereoOffer(own.connection, sdp), sdp);
    state.engine.maxSupportedProtocolVersion = 0;
    assert.equal(api.stereoOffer(own.connection, sdp), sdp);
});

test("unknown mids or unverified initial transceiver order leave SDP unchanged", async () => {
    const { api, voice, ready } = harness();
    await ready();
    const { connection } = voice();
    const sdp = stereoFixtureLines.join("\r\n");
    connection.audioTransceiver.mid = "missing-mid";
    assert.equal(api.stereoOffer(connection, sdp), sdp);
    connection.audioTransceiver.mid = null;
    connection.pc.getTransceivers = () => [{}, connection.audioTransceiver];
    assert.equal(api.stereoOffer(connection, sdp), sdp);
    connection.pc.getTransceivers = () => [connection.audioTransceiver];
    assert.notEqual(api.stereoOffer(connection, sdp), sdp);
    const noOpus = sdp.replace("a=rtpmap:111 opus/48000/2", "a=rtpmap:111 PCMA/8000");
    assert.equal(api.stereoOffer(connection, noOpus), noOpus);
    const nonOfferedOpus = sdp.replace("m=audio 9 UDP/TLS/RTP/SAVPF 111 0", "m=audio 9 UDP/TLS/RTP/SAVPF 0");
    assert.equal(api.stereoOffer(connection, nonOfferedOpus), nonOfferedOpus);
});

test("a missing Opus fmtp is added only in the verified owned audio section and readonly remote descriptions are reconstructed", async () => {
    const { api, voice, ready } = harness();
    await ready();
    const { connection } = voice();
    const sdp = stereoFixtureLines.filter(line => line !== "a=fmtp:111 minptime=10;useinbandfec=1;stereo=0;sprop-stereo=0;usedtx=1").join("\r\n");
    const description = Object.freeze({ type: "answer", sdp });
    const answer = api.stereoAnswer(connection, description);
    assert.notEqual(answer, description);
    assert.equal(description.sdp, sdp);
    assert.equal(answer.type, "answer");
    assert.ok(answer.sdp.includes("a=rtpmap:111 opus/48000/2\r\na=fmtp:111 stereo=1;sprop-stereo=1"));
    assert.equal(api.stereoAnswer(connection, { type: "offer", sdp }).sdp, sdp);
    await api.stopDriverless();
    assert.equal(api.stereoOffer(connection, sdp), sdp);
});

test("actual UnifiedConnection offer and answer hooks execute without changing DAVE or existing transceiver identities", async () => {
    const { api, voice, ready, context } = harness();
    await ready();
    const { connection } = voice();
    const sdp = stereoFixtureLines.join("\r\n");
    let browser = fixture.browser;
    for (const replacement of api.driverlessPatches[1].replacement)
        browser = browser.replace(canonicalize(replacement.match), replacement.replace.replaceAll("$self", "bridge"));
    context.b = { x: { STREAM: "stream" }, fd: { WEB_SCREEN_SHARE_AUDIO: "screen-share-audio" } };
    context.eU = () => value => [...value];
    context.eG = () => value => new Map(value);
    context.ey = value => ({ sdp: value });
    context.W = { y: { Video: "video", Connected: "connected", SdpError: "sdp-error" } };
    connection.experimentFlags = new Set();
    connection.isScreenShareAudioEnabled = vm.runInContext(`({${methodSource(browser, "isScreenShareAudioEnabled")}}).isScreenShareAudioEnabled`, context);
    connection.handleNegotiationNeeded = vm.runInContext(`({${methodSource(browser, "handleNegotiationNeeded")}}).handleNegotiationNeeded`, context);
    connection.setRemoteAnswer = vm.runInContext(`({${methodSource(browser, "setRemoteAnswer")}}).setRemoteAnswer`, context);
    connection.unassignedStreams = { audio: [], video: [] };
    connection.users = new Map();
    connection.sdp = null;
    connection.makeOfferAnswerOptions = () => ({});
    connection.logger = { warn() {}, info() {} };
    connection.emit = () => {};
    connection.videoStreamParameters = [{ ssrc: 0, rtxSsrc: 0 }];
    const manager = connection.daveSessionManager;
    const transceiver = connection.audioTransceiver;
    let local;
    let remote;
    connection.pc.createOffer = async () => ({ type: "offer", sdp });
    connection.pc.setLocalDescription = async description => { local = description; };
    connection.pc.setRemoteDescription = async description => { remote = description; };
    connection.parseLocalDescription = () => ({ sdp: local.sdp, outboundStreams: [], codecs: [], audioSSRC: 0, videoSSRC: 0, rtxSSRC: 0, extensions: [] });
    await connection.handleNegotiationNeeded(true);
    assert.ok(local.sdp.includes("usedtx=1;stereo=1;sprop-stereo=1"));
    const immutableAnswer = Object.freeze({ type: "answer", sdp });
    connection.generateSDPAnswer = () => ({ answer: immutableAnswer, remainingAudioStreams: [], remainingVideoStreams: [] });
    await connection.setRemoteAnswer([], [], [], new Map());
    assert.notEqual(remote, immutableAnswer);
    assert.equal(remote.sdp, local.sdp);
    assert.equal(connection.daveSessionManager, manager);
    assert.equal(connection.audioTransceiver, transceiver);
});

test("read-only diagnostics require the registered own default connection and do not capture audio", async () => {
    const { api, voice, state } = harness();
    const missing = await api.getVoiceStereoDiagnostics();
    assert.equal(missing.status, "no-voice");
    assert.equal(Number.isNaN(Date.parse(missing.checkedAt)), false);
    const other = voice("other");
    const stream = voice("self", "stream");
    let inspected = 0;
    for (const connection of [other.connection, stream.connection])
        connection.audioTransceiver.sender.getStats = async () => { inspected++; throw new Error("must not inspect this connection"); };
    assert.equal((await api.getVoiceStereoDiagnostics()).status, "no-voice");
    assert.equal(inspected, 0);
    assert.equal(state.captures.length, 0);
});

test("read-only diagnostics identify Send OFF and preserve the ordinary microphone stream", async () => {
    const { api, voice, state, ready } = harness();
    await ready();
    const { input, connection } = voice();
    await input.enable();
    await Promise.resolve();
    const stream = input.stream;
    const manager = connection.daveSessionManager;
    const result = await api.getVoiceStereoDiagnostics();
    assert.equal(result.status, "mix-off");
    assert.ok(result.details.some(line => line.includes("Send to voice: OFF")));
    assert.equal(input.stream, stream);
    assert.equal(stream.getAudioTracks()[0].readyState, "live");
    assert.equal(connection.daveSessionManager, manager);
    assert.equal(state.captures.length, 1);
});

function diagnoseStereoSetup(connection, api) {
    const sdp = api.stereoOffer(connection, stereoFixtureLines.join("\r\n"));
    connection.pc.localDescription = { type: "offer", sdp };
    connection.pc.remoteDescription = { type: "answer", sdp };
    connection.audioTransceiver.sender.getParameters = () => ({
        codecs: [{ mimeType: "audio/opus", channels: 2, clockRate: 48_000, payloadType: 111, sdpFmtpLine: "PRIVATE_CODEC_AUTH_MUST_NOT_LEAK" }],
        encodings: []
    });
}

test("diagnostics sample the owned sender, redact identifiers and report requested rather than proven stereo", async () => {
    const { api, voice, state, ready } = harness();
    await ready();
    const { input, connection } = voice();
    const mix = new Stream([new Track()]);
    await api.setDiscordMixedInput(true, mix);
    diagnoseStereoSetup(connection, api);
    let samples = 0;
    connection.audioTransceiver.sender.getStats = async () => new Map([
        ["PRIVATE_OUTBOUND_IDENTIFIER", { type: "outbound-rtp", kind: "audio", mid: "own-audio", packetsSent: 10 + samples * 4, bytesSent: 1000 + samples++ * 400 }],
        ["PRIVATE_OTHER_IDENTIFIER", { type: "outbound-rtp", kind: "audio", mid: "remote-audio", packetsSent: 999_999, bytesSent: 999_999 }],
        ["PRIVATE_CANDIDATE_IDENTIFIER", { type: "local-candidate", address: "PRIVATE_SERVER_IP", port: 12345 }]
    ]);
    const original = input.stream;
    const captures = state.captures.length;
    const result = await api.getVoiceStereoDiagnostics();
    assert.equal(result.status, "stereo-requested");
    assert.ok(result.summary.includes("not verified"));
    assert.ok(result.details.includes("Own outbound audio over 500 ms: +4 packets, +400 bytes."));
    assert.ok(result.details.some(line => line.includes("capability, not encoded-frame proof")));
    assert.ok(result.details.some(line => line.includes("Actual local SDP") && line.includes("stereo=1, sprop-stereo=1")));
    assert.ok(result.details.some(line => line.includes("Actual remote SDP") && line.includes("stereo=1, sprop-stereo=1")));
    assert.equal(samples, 2);
    const printed = JSON.stringify(result);
    for (const secret of ["PRIVATE_", "fixture-pwd", "fixture-ufrag", "fixture-fingerprint", "own-audio", "remote-audio", "a=", "999999"])
        assert.ok(!printed.includes(secret), secret);
    assert.equal(input.stream, original);
    assert.equal(state.captures.length, captures);
    assert.equal(mix.getAudioTracks()[0].readyState, "live");
});

test("latency diagnostics calculate the own packet queue from deltas and expose only linked peer numbers", async () => {
    const { api, voice, state, ready } = harness();
    await ready();
    const { connection } = voice();
    await api.setDiscordMixedInput(true, new Stream([new Track()]));
    diagnoseStereoSetup(connection, api);
    let samples = 0;
    connection.audioTransceiver.sender.getStats = async () => {
        const sample = samples++;
        return new Map([
            ["PRIVATE_OUTBOUND", { id: "PRIVATE_OUTBOUND", type: "outbound-rtp", kind: "audio", mid: "own-audio", packetsSent: 100 + sample * 10, bytesSent: 1000 + sample * 500, totalPacketSendDelay: 1 + sample * 0.2, remoteId: "PRIVATE_PEER", transportId: "PRIVATE_TRANSPORT" }],
            ["PRIVATE_PEER", { id: "PRIVATE_PEER", type: "remote-inbound-rtp", localId: "PRIVATE_OUTBOUND", roundTripTime: 0.08, jitter: 0.005, packetsLost: 3, fractionLost: 0.02 }],
            ["PRIVATE_OTHER_PEER", { type: "remote-inbound-rtp", localId: "PRIVATE_OTHER_OUTBOUND", roundTripTime: 99, jitter: 88, packetsLost: 999_999 }],
            ["PRIVATE_TRANSPORT", { type: "transport", selectedCandidatePairId: "PRIVATE_PAIR" }],
            ["PRIVATE_PAIR", { type: "candidate-pair", currentRoundTripTime: 0.09, localCandidateId: "PRIVATE_LOCAL", remoteCandidateId: "PRIVATE_REMOTE", address: "PRIVATE_SERVER_IP", port: 43210 }]
        ]);
    };
    const captures = state.captures.length;
    const result = await api.getVoiceStereoDiagnostics();
    const text = JSON.stringify(result);
    assert.ok(text.includes("20.00 ms average before the OS socket"));
    assert.ok(text.includes("RTCP RTT 80.0 ms"));
    assert.ok(text.includes("RTP jitter 5.0 ms"));
    assert.ok(text.includes("packets lost 3"));
    assert.ok(text.includes("reported loss 2.00%"));
    assert.ok(text.includes("ICE path RTT: 90.0 ms"));
    assert.ok(text.includes("do not measure the listener's jitter buffer or playback delay"));
    for (const secret of ["PRIVATE_", "own-audio", "43210", "999999", "99000", "fixture-pwd", "a="])
        assert.equal(text.includes(secret), false, secret);
    assert.equal(state.captures.length, captures);
    assert.equal(samples, 2);
    assert.equal(result.status, "stereo-requested");
});

test("latency diagnostics skip non-finite fields and mismatched remote reports", async () => {
    const { api, voice, ready } = harness();
    await ready();
    const { connection } = voice();
    await api.setDiscordMixedInput(true, new Stream([new Track()]));
    diagnoseStereoSetup(connection, api);
    let samples = 0;
    connection.audioTransceiver.sender.getStats = async () => new Map([
        ["PRIVATE_OUTBOUND", { id: "PRIVATE_OUTBOUND", type: "outbound-rtp", kind: "audio", mid: "own-audio", packetsSent: samples++, bytesSent: samples * 100, totalPacketSendDelay: Infinity, remoteId: "PRIVATE_WRONG", transportId: "PRIVATE_TRANSPORT" }],
        ["PRIVATE_WRONG", { type: "remote-inbound-rtp", localId: "PRIVATE_FOREIGN", roundTripTime: 12345, jitter: 67890, packetsLost: 999_999 }],
        ["PRIVATE_TRANSPORT", { type: "transport", selectedCandidatePairId: "PRIVATE_PAIR" }],
        ["PRIVATE_PAIR", { type: "candidate-pair", currentRoundTripTime: NaN }]
    ]);
    const result = await api.getVoiceStereoDiagnostics();
    const text = JSON.stringify(result);
    assert.ok(text.includes("Own RTP packet queue: unavailable"));
    assert.ok(text.includes("Immediate RTC peer report: unavailable"));
    for (const rejected of ["PRIVATE_", "Infinity", "NaN", "12345", "67890", "999999", "ICE path RTT:"])
        assert.equal(text.includes(rejected), false, rejected);
});

test("latency diagnostics treat zero transmitted packets as unavailable queue timing rather than zero latency", async () => {
    const { api, voice, ready } = harness();
    await ready();
    const { connection } = voice();
    await api.setDiscordMixedInput(true, new Stream([new Track()]));
    diagnoseStereoSetup(connection, api);
    connection.audioTransceiver.sender.getStats = async () => new Map([
        ["PRIVATE_OUTBOUND", { id: "PRIVATE_OUTBOUND", type: "outbound-rtp", kind: "audio", mid: "own-audio", packetsSent: 10, bytesSent: 100, totalPacketSendDelay: 0.3 }],
        ["PRIVATE_PEER", { type: "remote-inbound-rtp", localId: "PRIVATE_OUTBOUND", roundTripTime: Infinity, jitter: NaN, fractionLost: 2 }]
    ]);
    const result = await api.getVoiceStereoDiagnostics();
    const text = JSON.stringify(result);
    assert.ok(text.includes("no packets in the sample"));
    assert.ok(text.includes("Immediate RTC peer report: unavailable"));
    assert.equal(text.includes("0.00 ms average"), false);
    assert.equal(text.includes("Infinity"), false);
    assert.equal(text.includes("NaN"), false);
});

test("a codec capability of two channels does not prove stereo when the real track or SDP is mono", async () => {
    const { api, voice, ready } = harness();
    await ready();
    const { input, connection } = voice();
    await api.setDiscordMixedInput(true, new Stream([new Track()]));
    diagnoseStereoSetup(connection, api);
    connection.pc.remoteDescription.sdp = stereoFixtureLines.join("\r\n");
    let result = await api.getVoiceStereoDiagnostics();
    assert.equal(result.status, "mono");
    assert.ok(result.details.some(line => line.includes("supported channels (capability")));
    diagnoseStereoSetup(connection, api);
    input.stream.getAudioTracks()[0].channelCount = 1;
    result = await api.getVoiceStereoDiagnostics();
    assert.equal(result.status, "mono");
    input.stream.getAudioTracks()[0].channelCount = undefined;
    result = await api.getVoiceStereoDiagnostics();
    assert.equal(result.status, "unverified");
    input.stream.getAudioTracks()[0].channelCount = 2;
    connection.daveSessionManager.currentEncryptorProtocolVersion = 0;
    result = await api.getVoiceStereoDiagnostics();
    assert.equal(result.status, "unverified");
    assert.ok(result.summary.includes("encrypted voice readiness"));
    connection.daveSessionManager.currentEncryptorProtocolVersion = 1;
    input.stream.getAudioTracks()[0].enabled = false;
    result = await api.getVoiceStereoDiagnostics();
    assert.equal(result.status, "stereo-requested");
    assert.ok(result.summary.includes("outgoing track is disabled"));
});

test("diagnostics reject unverified SDP identity and unrelated fallback statistics", async () => {
    const { api, voice, ready } = harness();
    await ready();
    const { connection } = voice();
    await api.setDiscordMixedInput(true, new Stream([new Track()]));
    diagnoseStereoSetup(connection, api);
    connection.audioTransceiver.mid = "different-mid";
    connection.pc.getStats = async () => new Map([
        ["PRIVATE_FOREIGN_OUTBOUND", { type: "outbound-rtp", kind: "audio", mid: "someone-else", packetsSent: 123_456, bytesSent: 987_654 }]
    ]);
    const result = await api.getVoiceStereoDiagnostics();
    assert.equal(result.status, "unverified");
    assert.ok(result.details.some(line => line.includes("not uniquely associated")));
    assert.ok(result.details.some(line => line.includes("own audio section not verified")));
    assert.ok(!JSON.stringify(result).includes("123456"));
});

test("statistics timeouts are bounded and a changed voice connection invalidates the diagnostic snapshot", async () => {
    const timed = harness();
    await timed.ready();
    const first = timed.voice();
    await timed.api.setDiscordMixedInput(true, new Stream([new Track()]));
    diagnoseStereoSetup(first.connection, timed.api);
    timed.context.setTimeout = (callback, delay) => setTimeout(callback, delay === 1000 ? 20 : delay);
    first.connection.audioTransceiver.sender.getStats = () => new Promise(() => {});
    const timeout = await timed.api.getVoiceStereoDiagnostics();
    assert.ok(timeout.details.includes("Own outbound audio counters: unavailable."));
    const changed = harness();
    await changed.ready();
    const second = changed.voice();
    await changed.api.setDiscordMixedInput(true, new Stream([new Track()]));
    diagnoseStereoSetup(second.connection, changed.api);
    second.connection.audioTransceiver.sender.getStats = async () => new Map([
        ["own", { type: "outbound-rtp", kind: "audio", mid: "own-audio", packetsSent: 1, bytesSent: 100 }]
    ]);
    const checking = changed.api.getVoiceStereoDiagnostics();
    await new Promise(resolve => setTimeout(resolve, 20));
    changed.state.engine.connections.delete(second.connection);
    const result = await checking;
    assert.equal(result.status, "unverified");
    assert.ok(result.summary.includes("Voice changed"));
});

test("actual enable reacquires an already enabled input and sends only a clone", async () => {
    const { state, api, voice, ready } = harness();
    await ready();
    const { input } = voice();
    await input.enable();
    const original = input.stream;
    const mix = new Stream([new Track()]);
    await api.setDiscordMixedInput(true, mix);
    assert.equal(state.captures.length, 2);
    assert.equal(original.getAudioTracks()[0].readyState, "ended");
    assert.notEqual(input.stream, mix);
    assert.notEqual(input.stream.getAudioTracks()[0], mix.getAudioTracks()[0]);
    assert.equal(input.stream.getAudioTracks()[0].readyState, "live");
    assert.equal(mix.getAudioTracks()[0].readyState, "live");
});

test("actual Krisp dispose callbacks release raw captures without stopping the replacement", async () => {
    const { state, api, voice, ready } = harness({ krisp: true });
    await ready();
    const { input } = voice();
    await input.enable();
    const originalFilter = state.filters[0];
    const mix = new Stream([new Track()]);
    await api.setDiscordMixedInput(true, mix);
    assert.ok(originalFilter.disposed);
    assert.ok(state.filters[1].disposed);
    assert.ok(state.captures.every(stream => stream.getAudioTracks()[0].readyState === "ended"));
    assert.equal(input.stream.getAudioTracks()[0].readyState, "live");
    assert.equal(mix.getAudioTracks()[0].readyState, "live");
    assert.equal(state.warnings.length, 0);
});

test("disable restores ordinary capture and repeated disable does not recapture it", async () => {
    const { state, api, voice, ready } = harness({ krisp: true });
    await ready();
    const { input } = voice();
    const mix = new Stream([new Track()]);
    await api.setDiscordMixedInput(false);
    assert.equal(state.captures.length, 0);
    await api.setDiscordMixedInput(true, mix);
    const clone = input.stream.getAudioTracks()[0];
    await api.setDiscordMixedInput(false);
    const captures = state.captures.length;
    assert.equal(clone.readyState, "ended");
    assert.equal(input.stream.getAudioTracks()[0].readyState, "live");
    assert.ok(!state.filters.at(-1).disposed);
    await api.stopDriverless();
    assert.equal(state.captures.length, captures);
    assert.equal(mix.getAudioTracks()[0].readyState, "live");
});

test("other users, screenshare and unregistered VAD captures keep their original streams", async () => {
    const { api, voice, ready } = harness();
    await ready();
    voice();
    await api.setDiscordMixedInput(true, new Stream([new Track()]));
    for (const other of [voice("other"), voice("self", "stream")]) {
        await other.input.enable();
        const original = other.input.stream;
        api.replaceVoiceInputStream(other.input);
        assert.equal(other.input.stream, original);
        assert.equal(original.getAudioTracks()[0].readyState, "live");
    }
    const vad = { stream: new Stream([new Track()]), async enable() {} };
    const original = vad.stream;
    api.replaceVoiceInputStream(vad);
    assert.equal(vad.stream, original);
});

test("Discord mute changes affect the cloned outgoing track without changing the engine track", async () => {
    const { api, voice, ready } = harness();
    await ready();
    const { input } = voice();
    input._mute = true;
    const mix = new Stream([new Track()]);
    await api.setDiscordMixedInput(true, mix);
    assert.equal(input.stream.getAudioTracks()[0].enabled, false);
    assert.equal(mix.getAudioTracks()[0].enabled, true);
});

test("native backend and missing own voice fail without opening or closing microphones", async () => {
    const { state, api } = harness();
    const mix = new Stream([new Track()]);
    state.engine = new NativeEngine();
    await assert.rejects(api.setDiscordMixedInput(true, mix), /DAVE browser voice is unavailable/);
    state.engine = new BrowserEngine();
    await assert.rejects(api.setDiscordMixedInput(true, mix), /Join a voice channel/);
    assert.equal(state.captures.length, 0);
    assert.equal(mix.getAudioTracks()[0].readyState, "live");
});

test("stale connection cleanup stops its exported clone without reopening a microphone", async () => {
    const { state, api, voice, ready } = harness();
    await ready();
    const { input, connection } = voice();
    const mix = new Stream([new Track()]);
    await api.setDiscordMixedInput(true, mix);
    const clone = input.stream.getAudioTracks()[0];
    state.engine.connections.delete(connection);
    const captures = state.captures.length;
    await api.stopDriverless();
    assert.equal(state.captures.length, captures);
    assert.equal(clone.readyState, "ended");
    assert.equal(mix.getAudioTracks()[0].readyState, "live");
});

test("disabling during pending actual capture cannot later enable the mixed output", async () => {
    const { state, api, voice, ready } = harness();
    await ready();
    const { input } = voice();
    let release;
    state.captureGate = new Promise(resolve => { release = resolve; });
    const mix = new Stream([new Track()]);
    const enabling = api.setDiscordMixedInput(true, mix);
    await Promise.resolve();
    const disabling = api.setDiscordMixedInput(false);
    release();
    await assert.rejects(enabling, /cancelled/);
    await disabling;
    assert.notEqual(input.stream, mix);
    assert.equal(input.stream.getAudioTracks()[0].readyState, "live");
    assert.equal(mix.getAudioTracks()[0].readyState, "live");
});

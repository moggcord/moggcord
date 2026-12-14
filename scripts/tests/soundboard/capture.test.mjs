/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

import { fixture } from "./fixture-loader.mjs";

const require = createRequire(new URL("../../../package.json", import.meta.url));
const ts = require("typescript");
const source = readFileSync(new URL("../../../src/moggcordplugins/soundboardStudio.desktop/capture.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const tick = () => new Promise(resolve => setImmediate(resolve));
const gate = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function classSource(name) {
    const ast = ts.createSourceFile("client.js", `({${fixture.browser}})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    let result;
    const visit = node => { if (ts.isClassDeclaration(node) && node.name?.text === name) result = node.getText(ast); ts.forEachChild(node, visit); };
    visit(ast);
    assert.ok(result);
    return result;
}
class Track {
    constructor(kind = "video") { this.kind = kind; this.readyState = "live"; this.label = "Selected screen"; this.enabled = true; this.constraints = {}; this.updates = []; }
    stop() { this.readyState = "ended"; }
    async applyConstraints(value) { this.constraints = value; this.updates.push(value); if (this.applyGate) await this.applyGate(this.updates.length); }
    getConstraints() { return this.constraints; }
}
class Stream {
    constructor(tracks = [new Track()]) { this.tracks = tracks; }
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks.filter(track => track.kind === "video"); }
    getAudioTracks() { return this.tracks.filter(track => track.kind === "audio"); }
}
function harness(options = {}) {
    const state = { enumerations: [], requests: [], streams: [], notices: [], ended: 0, attachments: [], registry: new Map(), displayCalls: 0 };
    const module = { exports: {} };
    const context = vm.createContext({ module, exports: module.exports, Set, WeakSet, WeakMap, Reflect, Promise, Error,
        window: options.desktop === false ? {} : { DiscordNative: { desktopCapture: { async getDesktopCaptureSources(value) {
            state.enumerations.push(value);
            if (options.enumGate) await options.enumGate.promise;
            if (options.enumError) throw new Error("Enumeration failed");
            return options.sources ?? [{ id: "screen:0:0" }, { id: "window:42:0" }];
        } } } },
        navigator: { mediaDevices: {
            async getDisplayMedia() { state.displayCalls++; return new Stream(); },
            async getUserMedia(value) {
                state.requests.push(value);
                if (options.captureGate) await options.captureGate.promise;
                if (options.captureError) throw new Error("Permission denied");
                const stream = new Stream(options.noVideo ? [] : [new Track(), ...(value.audio && !options.noAudio ? [new Track("audio")] : [])]);
                const index = state.streams.length;
                if (options.applyGate) stream.getVideoTracks().forEach(track => { track.applyGate = count => options.applyGate(index, count); });
                state.streams.push(stream);
                return stream;
            }
        } },
        require(name) {
            if (name === "@utils/Logger") return { Logger: class { info() {} warn() {} } };
            if (name === "@webpack/common") return { showToast: (...args) => state.notices.push(args), Toasts: { Type: { FAILURE: "failure", MESSAGE: "message" } } };
            throw new Error(name);
        },
        R: { EventEmitter }, X: { ju(stream) { const id = `stream-${state.registry.size}`; state.registry.set(id, stream); return id; }, it(id) { state.registry.delete(id); } }
    });
    vm.runInContext(compiled, context);
    const api = module.exports;
    context.captureApi = api;
    const desktop = classSource("e5").replace("await navigator.mediaDevices.getDisplayMedia(i)", "await captureApi.desktopMedia(e,i)");
    vm.runInContext(`${desktop};${classSource("e4")};globalThis.Pool=e4;`, context);
    let connection = { context: "stream", userId: "self", streamUserId: "self", input: null };
    const connections = new Set([connection]);
    const engine = {
        desktopInputPool: new context.Pool(), connections,
        handleDesktopSourceEnd() { state.ended++; engine.setGoLiveSource(null, "stream"); },
        setGoLiveSource(value, target) {
            if (api.routeDesktopSource(engine, value, target)) return;
            if (value === null) { connection.input?.destroy(); connection.input = null; return; }
            const input = this.desktopInputPool.get(value.desktopDescription.id);
            if (!input) return;
            connection.input?.destroy(); connection.input = input;
            state.attachments.push({ input, value, target });
        }
    };
    const start = (id = "screen:0:0", sound = false, resolution = 720) => engine.setGoLiveSource({ desktopDescription: { id, soundboardStudioAudio: sound }, quality: { resolution, frameRate: 30 } }, "stream");
    return { api, engine, state, start, context, changeConnection() {
        connections.delete(connection); connection = { context: "stream", userId: "self", streamUserId: "self", input: null }; connections.add(connection);
    }, connection: () => connection };
}
test("import and non-desktop, default voice and receiving stream paths do not enumerate or capture", () => {
    const h = harness();
    assert.equal(h.state.enumerations.length, 0);
    assert.equal(h.api.routeDesktopSource(h.engine, { desktopDescription: { id: "screen:0:0" } }, "default"), false);
    h.connection().streamUserId = "someone-else";
    assert.equal(h.api.routeDesktopSource(h.engine, { desktopDescription: { id: "screen:0:0" } }, "stream"), false);
    assert.equal(h.state.requests.length, 0);
    const browser = harness({ desktop: false });
    assert.equal(browser.api.routeDesktopSource(browser.engine, {}, "stream"), false);
});
test("native selected source is validated then registered in the actual Discord desktop pool and attached once", async () => {
    const h = harness(); h.start(); await tick();
    assert.equal(h.state.requests.length, 1);
    const request = h.state.requests[0];
    assert.equal(request.audio, false);
    assert.equal(request.video.mandatory.chromeMediaSourceId, "screen:0:0");
    assert.equal(h.state.enumerations[0].types[0], "screen");
    assert.equal(h.state.attachments.length, 1);
    assert.equal(h.connection().input.stream.getVideoTracks()[0].getConstraints().height.ideal, 720);
    assert.equal(Object.keys(h.engine.desktopInputPool.pool).length, 0);
    assert.equal(h.state.registry.size, 1);
    h.engine.setGoLiveSource(null, "stream");
    assert.equal(h.state.streams[0].getVideoTracks()[0].readyState, "ended");
    assert.equal(h.state.registry.size, 0);
});
test("same source quality update does not destroy or reattach an active capture", async () => {
    const h = harness(); h.start(); await tick(); h.start("screen:0:0", false, 1080); await tick();
    assert.equal(h.state.requests.length, 1); assert.equal(h.state.attachments.length, 1);
    assert.equal(h.state.streams[0].getVideoTracks()[0].getConstraints().height.ideal, 1080);
    assert.equal(h.state.streams[0].getVideoTracks()[0].readyState, "live");
    h.api.stopDesktopCaptures();
});
test("pending quality updates use the latest quality without creating a duplicate capture", async () => {
    const pending = gate(); const h = harness({ captureGate: pending });
    h.start(); h.start("screen:0:0", false, 1080); pending.resolve(); await tick();
    assert.equal(h.state.requests.length, 1); assert.equal(h.state.attachments.length, 1);
    assert.equal(h.connection().input.stream.getVideoTracks()[0].getConstraints().height.ideal, 1080);
    h.api.stopDesktopCaptures();
});
test("cancelling while enumeration is pending never starts a capture afterward", async () => {
    const pending = gate(); const h = harness({ enumGate: pending }); h.start();
    h.engine.setGoLiveSource(null, "stream"); pending.resolve(); await tick();
    assert.equal(h.state.requests.length, 0); assert.equal(h.state.attachments.length, 0); assert.equal(h.state.notices.length, 0);
});
test("cancelling while capture is pending stops every returned track and never attaches it", async () => {
    const pending = gate(); const h = harness({ captureGate: pending }); h.start(); await tick();
    h.engine.setGoLiveSource(null, "stream"); pending.resolve(); await tick();
    assert.equal(h.state.attachments.length, 0); assert.equal(h.state.streams[0].getVideoTracks()[0].readyState, "ended");
    assert.equal(h.state.registry.size, 0); assert.equal(Object.keys(h.engine.desktopInputPool.pool).length, 0);
});
test("a replaced stream connection cannot receive a capture requested by the old one", async () => {
    const pending = gate(); const h = harness({ captureGate: pending }); h.start(); await tick();
    h.changeConnection(); pending.resolve(); await tick();
    assert.equal(h.state.attachments.length, 0); assert.equal(h.state.streams[0].getVideoTracks()[0].readyState, "ended");
});
test("source changes discard a late older result and retain the newly selected source", async () => {
    const pending = gate(); const h = harness({ captureGate: pending }); h.start(); await tick(); h.start("window:42:0"); await tick();
    pending.resolve(); await tick();
    assert.equal(h.state.attachments.length, 1); assert.equal(h.state.requests.length, 2);
    assert.equal(h.state.streams[0].getVideoTracks()[0].readyState, "ended");
    assert.equal(h.state.streams[1].getVideoTracks()[0].readyState, "live"); h.api.stopDesktopCaptures();
});
test("explicit full-screen audio requests system audio; default and window sharing do not capture audio", async () => {
    const h = harness(); h.start("screen:0:0", true); await tick();
    assert.equal(h.state.requests[0].audio.mandatory.chromeMediaSource, "desktop");
    assert.equal(h.state.streams[0].getAudioTracks().length, 1);
    h.engine.setGoLiveSource(null, "stream"); h.start("window:42:0", true); await tick();
    assert.equal(h.state.requests[1].audio, false); assert.match(h.state.notices[0][0], /video only/);
    h.api.stopDesktopCaptures();
});
test("enabling screen audio on an active source recaptures instead of silently ignoring the change", async () => {
    const h = harness(); h.start(); await tick(); h.start("screen:0:0", true); await tick();
    assert.equal(h.state.requests.length, 2); assert.equal(h.state.attachments.length, 2);
    assert.equal(h.state.streams[0].getVideoTracks()[0].readyState, "ended");
    assert.equal(h.connection().input.stream.getAudioTracks().length, 1); h.api.stopDesktopCaptures();
});
test("missing source, opaque picker source, enumeration and permission failures end the attempt visibly", async () => {
    for (const [options, id] of [[{ sources: [] }, "screen:0:0"], [{}, "prepicked:0"], [{}, "activity:42"], [{ enumError: true }, "screen:0:0"], [{ captureError: true }, "screen:0:0"]]) {
        const h = harness(options); h.start(id); await tick();
        assert.equal(h.state.attachments.length, 0); assert.equal(h.state.ended, 1); assert.equal(h.state.notices.length, 1);
        assert.equal(h.state.registry.size, 0);
    }
});
test("a missing requested audio track fails closed and stops video rather than pretending audio works", async () => {
    const h = harness({ noAudio: true }); h.start("screen:0:0", true); await tick();
    assert.equal(h.state.attachments.length, 0); assert.equal(h.state.ended, 1);
    assert.equal(h.state.streams[0].getVideoTracks()[0].readyState, "ended"); assert.match(h.state.notices[0][0], /System audio/);
});
test("plugin shutdown stops active capture and cancels any future attachment", async () => {
    const h = harness(); h.start(); await tick(); h.api.stopDesktopCaptures();
    assert.equal(h.state.streams[0].getVideoTracks()[0].readyState, "ended"); assert.equal(h.state.registry.size, 0);
    const pending = gate(); const next = harness({ enumGate: pending }); next.start(); next.api.stopDesktopCaptures(); pending.resolve(); await tick();
    assert.equal(next.state.requests.length, 0);
});
test("ordinary browser display capture preserves its existing permission-aware call unchanged", async () => {
    const h = harness({ desktop: false }); await h.api.desktopMedia({}, { video: true, audio: true });
    assert.equal(h.state.displayCalls, 1); assert.equal(h.state.requests.length, 0);
});
test("an already watched stream cannot block the separate outgoing screen capture", async () => {
    const h = harness(); const own = h.connection();
    h.engine.connections.clear(); h.engine.connections.add({ context: "stream", userId: "self", streamUserId: "other" }); h.engine.connections.add(own);
    h.start(); await tick(); assert.equal(h.state.attachments.length, 1); h.api.stopDesktopCaptures();
});
test("shutdown during an audio-mode replacement also stops the previously attached capture", async () => {
    const pending = gate(); const h = harness({ enumGate: pending }); pending.resolve(); h.start(); await tick();
    h.start("screen:0:0", true); h.api.stopDesktopCaptures(); await tick();
    assert.equal(h.state.streams[0].getVideoTracks()[0].readyState, "ended");
    assert(h.state.streams.every(stream => stream.getTracks().every(track => track.readyState === "ended")));
    assert.equal(h.state.registry.size, 0);
});
test("a stale same-label capture cannot remove a newer pending capture from Discord's pool", async () => {
    const first = gate(), second = gate();
    const h = harness({ applyGate: (index, count) => count === 2 ? (index === 0 ? first.promise : second.promise) : undefined });
    h.start(); await tick(); h.start("screen:0:0", true); await tick();
    const newer = h.engine.desktopInputPool.pool["Selected screen"];
    assert.equal(newer.stream, h.state.streams[1]);
    first.resolve(); await tick();
    assert.equal(h.engine.desktopInputPool.pool["Selected screen"], newer);
    second.resolve(); await tick();
    assert.equal(h.state.attachments.length, 1); assert.equal(h.connection().input, newer);
    assert.equal(h.state.streams[0].getVideoTracks()[0].readyState, "ended"); h.api.stopDesktopCaptures();
});

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

import { daveFixture, fixture } from "./fixture-loader.mjs";

const require = createRequire(new URL("../../../package.json", import.meta.url));
const ts = require("typescript");
const source = readFileSync(new URL("../../../src/moggcordplugins/soundboardStudio.desktop/driverless.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const codec = mimeType => ({ mimeType, clockRate: 90000 });
const normalize = regex => new RegExp(regex.source.replaceAll(/\\i/g, "(?:[A-Za-z_$][\\w$]*)"), regex.flags);

function member(contents, className, name) {
    const ast = ts.createSourceFile("actual-client.js", `({${contents}})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    let result;
    function visit(node) {
        if (ts.isClassDeclaration(node) && node.name?.text === className)
            result = node.members.find(value => name === "constructor" ? ts.isConstructorDeclaration(value) : value.name?.getText(ast) === name)?.getText(ast);
        ts.forEachChild(node, visit);
    }
    visit(ast);
    assert.ok(result, `Actual class member ${className}.${name} must exist`);
    return result;
}

function harness(options = {}) {
    const state = { capabilities: [], connections: [], negotiations: 0 };
    class Sender {
        static getCapabilities(kind) {
            state.capabilities.push(["send", kind]);
            if (options.throwCapabilities) throw new Error("Unavailable codec capabilities");
            return { codecs: options.sendCodecs ?? [codec("video/VP8"), codec("video/H264")] };
        }
        createEncodedStreams() {}
    }
    class Receiver {
        static getCapabilities(kind) {
            state.capabilities.push(["receive", kind]);
            return { codecs: options.receiveCodecs ?? [codec("video/VP8"), codec("video/H264")] };
        }
    }
    class PeerConnection {
        transceivers = [];
        constructor(settings) { this.settings = settings; state.connections.push(this); }
        addTransceiver(kind, settings) {
            const value = { kind, settings, sender: { track: null, replaceTrack(track) { this.track = track; } }, receiver: {} };
            this.transceivers.push(value);
            return value;
        }
        getTransceivers() { return this.transceivers; }
    }
    class Browser { static soundboardStudioDriverlessReady = true; }
    const module = { exports: {} };
    const desktop = options.desktop !== false;
    const context = vm.createContext({
        module, exports: module.exports,
        window: desktop ? { DiscordNative: {} } : {}, navigator: { userAgent: desktop ? "Discord Electron/39.0.0" : "Chrome/143.0.0" },
        AudioContext: class {}, MediaStream: class {}, Worker: class {}, crypto: { subtle: {} }, WebAssembly: {},
        RTCPeerConnection: PeerConnection, RTCRtpSender: Sender, RTCRtpReceiver: Receiver,
        Set, WeakSet, WeakMap, Reflect, Promise, Error, Date, clearTimeout, setTimeout,
        require(name) {
            if (name === "@utils/Logger") return { Logger: class { warn() {} info() {} } };
            if (name === "@webpack/common") return { MediaEngineStore: { getMediaEngine: () => undefined }, UserStore: { getCurrentUser: () => ({ id: "self" }) } };
            throw new Error(`Unexpected dependency ${name}`);
        }
    });
    vm.runInContext(compiled, context);
    const api = module.exports;
    api.markDaveStoreReady();
    context.bridge = api;
    let browser = fixture.browser;
    for (const replacement of api.driverlessPatches[1].replacement) {
        const regex = normalize(replacement.match);
        assert.equal(Array.from(browser.matchAll(new RegExp(regex.source, "g"))).length, 1);
        browser = browser.replace(regex, replacement.replace.replaceAll("$self", "bridge"));
    }
    return { api, context, state, browser, Browser };
}

function actualCapabilities(context, browserName = "Electron") {
    const module = {};
    const load = id => { assert.equal(id, 214958); return {}; };
    load.n = () => () => ({ name: browserName, version: "39.0.0", ua: "Electron/39.0.0" });
    load.d = (target, getters, values) => Object.assign(target, values);
    const factory = vm.runInContext(`({${daveFixture.modules[396574]}})[396574]`, context);
    factory({}, module, load);
    return module;
}

function actualConnection(h, original = false) {
    const { context, state } = h;
    class Base extends EventEmitter {
        constructor(settings) {
            super();
            Object.assign(this, { context: settings.context, userId: settings.userId, voiceBitrate: 64000,
                input: { getVideoStream() {}, stream: null }, experimentFlags: new Set(),
                inactiveTransceivers: { audio: [], video: [] }, unassignedStreams: { audio: [], video: [] },
                users: new Map(), userIdsBySsrc: new Map(), daveSessionManager: null });
        }
        getAudioSendBitrate(value) { return value; }
        setExperimentFlag(flag, enabled) { if (enabled) this.experimentFlags.add(flag); }
        handleNegotiationNeeded() { state.negotiations++; }
        handleWebStreamingStats() {}
        applyWebStreamingDegradation() {}
    }
    class Dave {
        transforms = [];
        users = [];
        ssrcs = [];
        constructor(module) { this.module = module; }
        on() {}
        setupEncodedTransformsForTransceiver(transceiver) { this.transforms.push(transceiver); }
        createUser(id) { this.users.push(id); }
        updateSsrcs(...values) { this.ssrcs.push(values); }
    }
    const ec = actualCapabilities(context);
    assert.equal(ec.g7, false, "The actual Discord capability module excludes Electron video before the scoped patch");
    Object.assign(context, { Base, ec, eH: Dave, ez: () => true, eQ: false,
        eJ(transceiver, track) { transceiver.sender.replaceTrack(track); transceiver.direction = track ? "sendrecv" : "recvonly"; },
        T: { Vy: class { info() {} warn() {} error() {} } },
        W: { y: { MLSFailure: "mls-failure", SecureFramesUpdate: "secure-frames", Stats: "stats" } },
        b: { x: { STREAM: "stream" }, fd: new Proxy({}, { get: (_, key) => key }) }
    });
    const contents = original ? fixture.browser : h.browser;
    const members = ["constructor", "addTransceivers", "createUser", "isSSRCOwnedByOtherUser", "releaseSSRC", "setStream"].map(name => member(contents, "eZ", name));
    const Actual = vm.runInContext(`(class extends Base {${members.join("\n")}})`, context);
    return new Actual({ context: "default", userId: "self", dave: { realModuleFixture: true }, experiments: ["browser_transceiver_padding_removal"] });
}

test("the actual Electron video gate is repaired only when send and receive expose a common usable video codec", () => {
    const h = harness();
    assert.equal(actualCapabilities(h.context).g7, false);
    assert.equal(h.api.browserVideoSupported(false), true);
    assert.deepEqual(Array.from(h.api.browserFirst("native", "web", () => h.Browser)), ["web", "native"]);
    h.context.b = { O5: { VIDEO: "video" } };
    h.context.ec = { g7: false };
    const original = vm.runInContext(`({${member(fixture.browser, "tr", "supports")}}).supports`, h.context);
    const patched = vm.runInContext(`({${member(h.browser, "tr", "supports")}}).supports`, h.context);
    assert.equal(original("video"), false);
    assert.equal(patched("video"), true);
    assert.equal(patched("unrelated-native-feature"), false);
    assert.equal(h.context.ec.g7, false, "No global capability module is mutated");
    assert.ok(h.state.capabilities.every(([, kind]) => kind === "video"));
});

test("unavailable, auxiliary-only, mismatched and malformed video capabilities keep the native engine before loading browser voice", () => {
    const cases = [
        { sendCodecs: [] }, { receiveCodecs: [] }, { sendCodecs: [codec("video/rtx")] },
        { sendCodecs: [codec("video/VP8")], receiveCodecs: [codec("video/H264")] },
        { sendCodecs: [{ mimeType: "video/VP8", clockRate: 48000 }] }, { throwCapabilities: true }
    ];
    for (const options of cases) {
        const h = harness(options);
        assert.equal(h.api.browserVideoSupported(false), false);
        let loaded = false;
        assert.deepEqual(Array.from(h.api.browserFirst("native", "web", () => { loaded = true; return h.Browser; })), ["native", "web"]);
        assert.equal(loaded, false);
        assert.equal(h.state.connections.length, 0);
    }
    for (const field of ["RTCRtpReceiver", "RTCPeerConnection", "Worker"]) {
        const h = harness();
        h.context[field] = undefined;
        assert.equal(h.api.browserVideoSupported(false), false);
        assert.deepEqual(Array.from(h.api.browserFirst("native", "web", () => h.Browser)), ["native", "web"]);
    }
});

test("ordinary browser capability decisions remain unchanged without querying codec APIs", () => {
    const h = harness({ desktop: false, throwCapabilities: true });
    assert.equal(h.api.browserVideoSupported(false), false);
    assert.equal(h.api.browserVideoSupported(true), true);
    assert.deepEqual(Array.from(h.api.browserFirst("native", "web", () => h.Browser)), ["web", "native"]);
    assert.equal(h.state.capabilities.length, 0);
});

test("the actual UnifiedConnection constructor restores video transceivers and applies existing DAVE transforms to every sender and receiver", () => {
    const h = harness();
    const original = actualConnection(h, true);
    assert.equal(original.videoSupported, false);
    assert.deepEqual(original.pc.transceivers.map(value => value.kind), ["audio"]);
    const connection = actualConnection(h);
    assert.equal(connection.videoSupported, true);
    assert.deepEqual(connection.pc.transceivers.map(value => value.kind), ["audio", "video"]);
    assert.equal(connection.pc.settings.encodedInsertableStreams, true);
    assert.deepEqual(connection.daveSessionManager.transforms, connection.pc.transceivers);
    assert.equal(connection.videoTransceiver, connection.pc.transceivers[1]);
    const audio = { kind: "audio", mixerTrackFixture: true };
    const video = { kind: "video", capturedAfterUserConsentFixture: true };
    const manager = connection.daveSessionManager;
    connection.context = "stream";
    connection.setStream({ getAudioTracks: () => [audio], getVideoTracks: () => [video] });
    assert.equal(connection.audioTransceiver.sender.track, audio);
    assert.equal(connection.videoTransceiver.sender.track, video);
    assert.equal(connection.daveSessionManager, manager);
    assert.deepEqual(manager.transforms, connection.pc.transceivers);
});

test("actual remote-user video allocation retains SSRC ownership and existing DAVE setup", () => {
    const h = harness();
    const connection = actualConnection(h);
    connection.createUser("peer-one", 101, [201]);
    connection.createUser("peer-two", 102, [202]);
    assert.equal(connection.users.get("peer-one").videoSSRC, 201);
    assert.equal(connection.users.get("peer-two").videoSSRC, 202);
    assert.equal(connection.userIdsBySsrc.get(201), "peer-one");
    assert.equal(connection.userIdsBySsrc.get(202), "peer-two");
    assert.equal(connection.pc.transceivers.filter(value => value.kind === "video").length, 2);
    assert.deepEqual(connection.daveSessionManager.transforms, connection.pc.transceivers);
    assert.deepEqual(connection.daveSessionManager.users, ["peer-one", "peer-two"]);
    assert.deepEqual(structuredClone(connection.daveSessionManager.ssrcs), [["peer-one", 101, [201]], ["peer-two", 102, [202]]]);
});

test("missing either video anchor invalidates the grouped browser patch", () => {
    const { api } = harness();
    const group = api.driverlessPatches[1];
    assert.equal(group.group, true);
    for (const [before, after] of [
        ["case b.O5.VIDEO:return ec.g7;", "case b.O5.VIDEO:return otherVideo;"],
        ["this.videoSupported=ec.g7;", "this.videoSupported=otherVideo;"]
    ]) {
        const changed = fixture.browser.replace(before, after);
        assert.notEqual(changed, fixture.browser);
        assert.ok(group.replacement.some(value => !normalize(value.match).test(changed)));
    }
});

test("the actual browser desktop-source entry delegates before consuming its pool and preserves ordinary forwarding", () => {
    const h = harness();
    const selected = { desktopDescription: { id: "screen:0:0" }, quality: { resolution: 720 } };
    const input = { id: "registered-capture" };
    const calls = [];
    const connection = { userId: "self", streamUserId: "self", setDesktopInput(value) { calls.push(["input", value]); } };
    const engine = {
        desktopInputPool: { get(id) { calls.push(["pool", id]); return input; } },
        findConnection: () => connection,
        eachConnection(callback, context) { assert.equal(context, "stream"); callback(connection); }
    };
    h.context.b = { x: { STREAM: "stream" } };
    h.context.I = () => (value, message) => assert.ok(value, message);
    h.api.routeDesktopSource = (actualEngine, source, context) => {
        assert.equal(actualEngine, engine);
        assert.equal(source, selected);
        assert.equal(context, "stream");
        calls.push(["route"]);
        return true;
    };
    const actual = vm.runInContext(`({${member(h.browser, "tr", "setGoLiveSource")}}).setGoLiveSource`, h.context);
    actual.call(engine, selected, "stream");
    assert.deepEqual(calls, [["route"]]);
    h.api.routeDesktopSource = () => false;
    actual.call(engine, selected, "stream");
    assert.deepEqual(calls.slice(1), [["pool", "screen:0:0"], ["input", input]]);
    actual.call(engine, null, "stream");
    assert.deepEqual(calls.at(-1), ["input", null]);
});

test("the actual DesktopInput factory forwards original source constraints and options while retaining native pool ownership", async () => {
    const h = harness();
    const constraints = { width: { ideal: 1280 }, height: { ideal: 720 }, soundboardStudioDesktopSource: "screen:0:0" };
    const pool = {};
    const stream = { realCaptureFixture: true };
    let received;
    h.api.desktopMedia = async (original, options) => {
        received = { original, options };
        return stream;
    };
    h.context.navigator.mediaDevices = { getDisplayMedia() { throw new Error("Unscoped desktop capture must not bypass the adapter"); } };
    const Actual = vm.runInContext(`(class e5 {${member(h.browser, "e5", "get")} constructor(stream,pool){this.stream=stream;this.pool=pool}})`, h.context);
    const input = await Actual.get(constraints, false, pool);
    assert.equal(received.original, constraints);
    assert.equal(received.options.audio, false);
    assert.equal(received.options.video.soundboardStudioDesktopSource, constraints.soundboardStudioDesktopSource);
    assert.equal(received.options.video.frameRate, 30);
    assert.equal(input.stream, stream);
    assert.equal(input.pool, pool);
});

test("the two desktop routing patches leave actual DAVE transform and encryption-worker code unchanged", () => {
    const { api } = harness();
    let contents = fixture.browser;
    for (const replacement of api.driverlessPatches[1].replacement.slice(-2)) {
        const regex = normalize(replacement.match);
        assert.equal(Array.from(contents.matchAll(new RegExp(regex.source, "g"))).length, 1);
        contents = contents.replace(regex, replacement.replace.replaceAll("$self", "bridge"));
    }
    for (const name of ["setupEncodedTransformsForTransceiver", "setupEncryptionWorker", "prepareSecureFramesTransition"])
        assert.equal(member(contents, "eH", name), member(fixture.browser, "eH", name));
});

test("the actual Store event and go-live request retain the user's explicit system-audio choice without capturing", () => {
    const h = harness();
    let store = daveFixture.modules[24898];
    for (const replacement of h.api.driverlessPatches[2].replacement) {
        const regex = normalize(replacement.match);
        assert.equal(Array.from(store.matchAll(new RegExp(regex.source, "g"))).length, 1);
        store = store.replace(regex, replacement.replace.replaceAll("$self", "bridge"));
    }
    const ast = ts.createSourceFile("actual-store.js", `({${store}})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    let eventSource;
    let requestSource;
    function visit(node) {
        if (ts.isPropertyAssignment(node) && node.name.getText(ast) === "MEDIA_ENGINE_SET_GO_LIVE_SOURCE")
            eventSource = node.initializer.getText(ast);
        if (ts.isCallExpression(node) && node.expression.getText(ast) === "e9.setGoLiveSource"
            && ts.isObjectLiteralExpression(node.arguments[0])
            && node.arguments[0].properties.some(value => value.name?.getText(ast) === "desktopDescription"))
            requestSource = node.getText(ast);
        ts.forEachChild(node, visit);
    }
    visit(ast);
    assert.ok(eventSource);
    assert.ok(requestSource);
    const requests = [];
    Object.assign(h.context, {
        ez: { x: { DEFAULT: "default", STREAM: "stream" }, fS: { ACTIVITY: "activity" } },
        eU: { A: { getPidFromDesktopSource: () => 123 } }, p: { isPlatformEmbedded: false, uF: () => true },
        ta: "stream", tp: false, a: null,
        t7(videoEnabled, request) { requests.push(request); }
    });
    const actualEvent = vm.runInContext(`(${eventSource})`, h.context);
    for (const sound of [false, true]) {
        actualEvent({ settings: { desktopSettings: { sourceId: "screen:0:0", sound }, context: "stream", qualityOptions: { resolution: 1080, frameRate: 60 } } });
        const request = requests.at(-1);
        assert.equal(request.desktopSource.soundboardStudioAudio, sound);
        let received;
        Object.assign(h.context, {
            t: request, e: request.quality, r: false, a: false, s: 0, l: false, o: false, d: 0, c: 0, n: 0,
            i: { getExperimentalSoundshare: () => false }, nd: () => false, e0: 500,
            Z: { getConfig: () => ({ enabled: false }) },
            e9: { setGoLiveSource(value, context) { received = { value, context }; } }
        });
        vm.runInContext(requestSource, h.context);
        assert.equal(received.value.desktopDescription.soundboardStudioAudio, sound);
        assert.equal(received.value.desktopDescription.id, "screen:0:0");
        assert.equal(received.value.quality, request.quality);
        assert.equal(received.context, "stream");
    }
    assert.equal(h.state.connections.length, 0);
});

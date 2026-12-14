/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

import { fixture } from "./fixture-loader.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const parsed = ts.createSourceFile("actual-browser-module.js", `({${fixture.browser}})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const nodes = [];
function collect(node) { nodes.push(node); ts.forEachChild(node, collect); }
collect(parsed);
function unique(predicate) {
    const matches = nodes.filter(predicate);
    assert.equal(matches.length, 1);
    return matches[0];
}
const managerSource = unique(node => ts.isClassDeclaration(node) && node.name?.text === "eH").getText(parsed);
const connectionSource = unique(node => ts.isClassDeclaration(node) && node.name?.text === "eZ").getText(parsed);
const swapSource = unique(node => ts.isFunctionDeclaration(node) && node.name?.text === "eJ").getText(parsed);
const resourceSource = unique(node => ts.isMethodDeclaration(node) && node.name.getText(parsed) === "fetchAsyncResources").getText(parsed);
const tick = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
    return { promise, resolve, reject };
}

function resources({ supported = true, factory } = {}) {
    const loaded = [];
    const dave = { MaxSupportedProtocolVersion: () => 1 };
    const loader = id => {
        assert.equal(id, 882566);
        return { DaveModuleFactory: factory ?? (async () => dave) };
    };
    loader.e = async id => { loaded.push(id); };
    const context = vm.createContext({
        ez: () => supported, WebAssembly: {}, eW: null, eY: null, eK: null, e$: {}, n: loader,
        eX() { assert.equal(context.eY, dave); },
        ej: { info() {}, error() {} }, ti: { info() {}, error() {} }, Error, Promise
    });
    const fetchAsyncResources = vm.runInContext(`({${resourceSource}}).fetchAsyncResources`, context);
    const engine = { maxSupportedProtocolVersion: 0, fetchAsyncResources };
    return { engine, loaded, dave };
}

function connectionHarness({ supported = true, video = true } = {}) {
    const timeline = [];
    const swaps = [];
    const workers = [];
    const originalAudio = { kind: "audio", id: "ordinary-microphone" };
    const camera = { kind: "video", id: "existing-camera" };
    const stream = (audio, cameraTrack = video ? camera : undefined) => ({
        getAudioTracks: () => audio ? [audio] : [],
        getVideoTracks: () => cameraTrack ? [cameraTrack] : []
    });
    class Base extends EventEmitter {
        constructor(options) {
            super();
            this.userId = options.userId;
            this.context = options.context;
            this.experimentFlags = new Set();
            this.voiceBitrate = 64000;
            this.input = { stream: stream(originalAudio), getVideoStream: () => stream(undefined) };
        }
        setExperimentFlag(flag, enabled) { if (enabled) this.experimentFlags.add(flag); }
    }
    class Worker {
        constructor(url, options) {
            this.url = String(url);
            this.options = options;
            this.messages = [];
            workers.push(this);
            timeline.push("worker-created");
        }
        postMessage(message, transfers) { this.messages.push({ message, transfers }); }
        terminate() { this.terminated = true; }
    }
    class Transform {
        constructor(worker, options) {
            this.worker = worker;
            this.operation = options.operation;
            timeline.push(`transform:${options.operation}`);
        }
    }
    class Peer {
        constructor(options) {
            this.options = options;
            this.transceivers = [];
            this.iceConnectionState = "new";
            timeline.push("peer-created");
        }
        addTransceiver(kind, options) {
            const sender = {
                track: null, transform: null,
                replaceTrack(track) {
                    timeline.push(`replace:${kind}`);
                    const operation = deferred();
                    swaps.push({ kind, sender, track, operation });
                    operation.promise.catch(() => undefined);
                    return operation.promise;
                }
            };
            const transceiver = { sender, receiver: { transform: null }, direction: options.direction, kind };
            this.transceivers.push(transceiver);
            return transceiver;
        }
        getTransceivers() { return this.transceivers; }
    }
    const context = vm.createContext({
        e_: Base, p: { A: EventEmitter }, Worker, URL, RTCPeerConnection: Peer, RTCRtpScriptTransform: Transform,
        T: { Vy: class { info() {} warn() {} error() {} } },
        W: { y: { MLSFailure: "mls-failure", SecureFramesUpdate: "secure-frames", Stats: "stats" } },
        ec: { g7: video, LU: true }, ez: () => supported, eQ: false,
        b: { x: { DEFAULT: "default", STREAM: "stream" }, fd: { BROWSER_TRANSCEIVER_PADDING_REMOVAL: "padding" } },
        n: { b: "https://discord.com/", u: id => { assert.equal(id, 52584); return "fixture-worker.js"; } },
        ex: { INITIALIZE: "initialize", RTC_TRANSFORM: "transform" },
        eF: { PROTOCOL_VERSION_CHANGED: "version", KEY_RATCHET_SET: "ratchet" },
        ek: { ENCRYPT: "encrypt", DECRYPT: "decrypt" },
        Set, Map, ArrayBuffer, Promise, Error
    });
    const Manager = vm.runInContext(`(${managerSource})`, context);
    context.eH = Manager;
    vm.runInContext(swapSource, context);
    const Connection = vm.runInContext(`(${connectionSource})`, context);
    Connection.prototype.getAudioSendBitrate = () => 64000;
    Connection.prototype.handleNegotiationNeeded = () => { timeline.push("negotiate"); };
    const dave = { Session: class { delete() {} } };
    const connection = new Connection({ userId: "self", context: "default", dave, transientKeys: null, experiments: [] });
    const adoptAll = async () => {
        for (const swap of swaps.splice(0)) {
            swap.sender.track = swap.track;
            swap.operation.resolve();
        }
        await tick();
    };
    return { connection, timeline, swaps, workers, originalAudio, camera, stream, adoptAll };
}

test("the DAVE timeline audit executes the pinned actual Stable browser module", () => {
    assert.equal(parsed.parseDiagnostics.length, 0);
    assert.equal(fixture.url, "https://discord.com/assets/web.7313b47fcaa51471.js");
    assert.equal(createHash("sha256").update(fixture.browser).digest("hex"), "1caf1ee7d0388c26c060e0f66239d4b666605d01e32bb319eec946659b20c384");
});

test("upstream resource initialization without fetchDave advertises no DAVE protocol", async () => {
    const { engine, loaded } = resources();
    await engine.fetchAsyncResources({ fetchDave: false });
    assert.equal(engine.maxSupportedProtocolVersion, 0);
    assert.equal(engine.dave, undefined);
    assert.deepEqual(loaded, []);
});

test("upstream waits for actual DAVE factory completion before publishing its protocol version", async () => {
    const pending = deferred();
    const { engine, loaded, dave } = resources({ factory: () => pending.promise });
    const operation = engine.fetchAsyncResources({ fetchDave: true });
    await tick();
    assert.deepEqual(loaded, [95625, 174086, 563197, 218269, 483083]);
    assert.equal(engine.maxSupportedProtocolVersion, 0);
    assert.equal(engine.dave, undefined);
    pending.resolve(dave);
    await operation;
    assert.equal(engine.dave, dave);
    assert.equal(engine.maxSupportedProtocolVersion, 1);
});

test("DAVE initialization failures retain protocol zero and reject rather than silently claiming support", async () => {
    const { engine } = resources({ factory: async () => { throw new Error("fixture wasm unavailable"); } });
    await assert.rejects(engine.fetchAsyncResources({ fetchDave: true }), /fixture wasm unavailable/);
    assert.equal(engine.maxSupportedProtocolVersion, 0);
    assert.equal(engine.dave, undefined);
    const unsupported = resources({ supported: false });
    await assert.rejects(unsupported.engine.fetchAsyncResources({ fetchDave: true }), /Encoded transforms are not supported/);
    assert.equal(unsupported.engine.maxSupportedProtocolVersion, 0);
    assert.equal(unsupported.loaded.length, 0);
});

test("a capable upstream connection attaches audio and video encryption transforms before replacing tracks", async () => {
    const { connection, timeline, workers, adoptAll } = connectionHarness();
    assert.equal(connection.pc.options.encodedInsertableStreams, true);
    assert.ok(timeline.indexOf("worker-created") < timeline.indexOf("peer-created"));
    const firstSwap = timeline.findIndex(event => event.startsWith("replace:"));
    assert.ok(firstSwap > timeline.indexOf("transform:encrypt"));
    assert.ok(firstSwap > timeline.indexOf("transform:decrypt"));
    for (const transceiver of connection.pc.getTransceivers()) {
        assert.equal(transceiver.sender.transform.worker, workers[0]);
        assert.equal(transceiver.sender.transform.operation, "encrypt");
        assert.equal(transceiver.receiver.transform.worker, workers[0]);
        assert.equal(transceiver.receiver.transform.operation, "decrypt");
    }
    assert.equal(workers[0].messages[0].message.type, "initialize");
    await adoptAll();
    connection.daveSessionManager.destroy();
    assert.equal(workers[0].terminated, true);
});

test("raw microphone replacement reuses existing encrypted transceivers and preserves the camera track", async () => {
    const { connection, camera, stream, adoptAll } = connectionHarness();
    await adoptAll();
    const transceivers = connection.pc.getTransceivers().slice();
    const audioTransform = connection.audioTransceiver.sender.transform;
    const videoTransform = connection.videoTransceiver.sender.transform;
    const mixedTrack = { kind: "audio", id: "limited-local-mix" };
    connection.setStream(stream(mixedTrack));
    await adoptAll();
    assert.deepEqual(connection.pc.getTransceivers(), transceivers);
    assert.equal(connection.audioTransceiver.sender.transform, audioTransform);
    assert.equal(connection.videoTransceiver.sender.transform, videoTransform);
    assert.equal(connection.audioTransceiver.sender.track, mixedTrack);
    assert.equal(connection.videoTransceiver.sender.track, camera);
    connection.daveSessionManager.destroy();
});

test("the upstream stream setter returns before asynchronous sender adoption or rejection", async () => {
    const { connection, originalAudio, stream, swaps, adoptAll } = connectionHarness({ video: false });
    await adoptAll();
    const mixedTrack = { kind: "audio", id: "candidate-mix" };
    const returned = connection.setStream(stream(mixedTrack));
    assert.equal(returned, undefined);
    assert.equal(connection.audioTransceiver.sender.track, originalAudio);
    assert.equal(swaps.length, 1);
    swaps[0].operation.reject(new Error("fixture replaceTrack rejected"));
    await assert.rejects(swaps[0].operation.promise, /replaceTrack rejected/);
    assert.equal(connection.audioTransceiver.sender.track, originalAudio);
    connection.daveSessionManager.destroy();
});

test("upstream does not install DAVE transforms when encoded-stream capability is absent", async () => {
    const { connection, workers, adoptAll } = connectionHarness({ supported: false });
    assert.equal(connection.daveSessionManager, null);
    assert.equal(connection.pc.options.encodedInsertableStreams, false);
    assert.equal(workers.length, 0);
    for (const transceiver of connection.pc.getTransceivers()) {
        assert.equal(transceiver.sender.transform, null);
        assert.equal(transceiver.receiver.transform, null);
    }
    await adoptAll();
});

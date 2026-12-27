/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(new URL("../../../package.json", import.meta.url));
const { transform } = require("esbuild");
const ts = require("typescript");
const source = await readFile(new URL("../../../src/moggcordplugins/soundboardStudio.desktop/index.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("index.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let callback;
function findCallback(node) {
    if (ts.isJsxAttribute(node) && node.name.getText(file) === "diagnoseVoice" && ts.isJsxExpression(node.initializer))
        callback = node.initializer.expression;
    ts.forEachChild(node, findCallback);
}
findCallback(file);
assert(callback && ts.isArrowFunction(callback), "The actual soundboard diagnostic callback must be present");
const { code } = await transform(`export const diagnoseVoice = ${callback.getText(file)}`, { loader: "tsx", format: "cjs", target: "es2022" });

function fixture({ transport = "cable", sending = true, sendToVoice = true, selectedOutput = true, error, probeError } = {}) {
    const calls = { browser: 0, latency: 0, logs: [] };
    const settings = Object.freeze({ inputGain: 6, microphoneOutputBoost: 4, masterVolume: 43, sendToVoice, outputDeviceId: selectedOutput ? "cable" : "" });
    const snapshot = Object.freeze({
        voiceTransport: transport, settings, sending, error,
        outputDevices: Object.freeze([{ id: "cable", label: "CABLE Input (VB-Audio Virtual Cable)" }])
    });
    const streamResult = { checkedAt: "2026-01-01T00:00:00.000Z", status: "stereo-requested", summary: "Original browser voice result", details: ["Original browser voice detail"] };
    const module = { exports: {} };
    vm.runInNewContext(code, {
        module, exports: module.exports,
        controller: {
            getSnapshot: () => snapshot,
            getVoiceLatencyDiagnostics() { calls.latency++; return [`Mixer route: ${transport}; Send to voice: ${sendToVoice ? "ON" : "OFF"}.`, "Microphone latency fixture."]; }
        },
        async getVoiceStereoDiagnostics() { calls.browser++; if (probeError) throw probeError; return streamResult; },
        logger: { info(...args) { calls.logs.push(args); } }, Date,
        fetch() { throw new Error("Diagnostic test attempted a network request"); },
        Audio() { throw new Error("Diagnostic test attempted audio playback"); },
        AudioContext() { throw new Error("Diagnostic test attempted audio capture"); }
    });
    return { diagnose: module.exports.diagnoseVoice, calls, snapshot, streamResult };
}

test("active cable output reports only local routing and never probes browser voice", async () => {
    const f = fixture();
    const result = await f.diagnose();
    assert.equal(f.calls.browser, 0);
    assert.equal(result.status, "unverified");
    assert.match(result.summary, /Local cable output is active/);
    assert.match(result.summary, /remote playback are not verified/);
    assert.ok(result.details.some(detail => detail.includes("CABLE Input (VB-Audio Virtual Cable)")));
    assert.ok(result.details.some(detail => detail.includes("select CABLE Output")));
    assert.ok(result.details.some(detail => detail.includes("does not verify encoded stereo")));
    assert.doesNotMatch([result.summary, ...result.details].join("\n"), /No registered soundboard voice connection/);
    assert.equal(f.calls.latency, 1);
    assert.ok(result.details.some(detail => detail.includes("Microphone latency fixture")));
    assert.match(result.details[0], /input \+6 dB; microphone output boost \+4 dB; master 43%/);
    assert.equal(f.calls.logs.length, 1);
    assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
});

test("cable send disabled reports inactive output without claiming the user left voice", async () => {
    const f = fixture({ sending: false, sendToVoice: false });
    const result = await f.diagnose();
    assert.equal(f.calls.browser, 0);
    assert.equal(result.status, "mix-off");
    assert.match(result.summary, /Send to voice is off/);
    assert.doesNotMatch(result.summary, /not connected|No registered|no voice/i);
});

test("requested but inactive cable output retains its actionable mixer error", async () => {
    const error = "Choose CABLE Input (VB-Audio Virtual Cable) as the voice output device.";
    const f = fixture({ sending: false, selectedOutput: false, error });
    const result = await f.diagnose();
    assert.equal(f.calls.browser, 0);
    assert.equal(result.status, "mix-off");
    assert.match(result.summary, /on, but virtual cable output is not active/);
    assert.ok(result.details.includes(`Mixer error: ${error}`));
    assert.ok(result.details.includes("Selected cable output: None selected."));
    assert.doesNotMatch(result.summary, /Local cable output is active/);
});

test("stream routing preserves the original browser diagnostic and microphone details", async () => {
    const f = fixture({ transport: "stream" });
    const result = await f.diagnose();
    assert.equal(f.calls.browser, 1);
    assert.equal(result, f.streamResult);
    assert.equal(result.status, "stereo-requested");
    assert.equal(result.summary, "Original browser voice result");
    assert.ok(result.details.includes("Original browser voice detail"));
    assert.ok(result.details.includes("Microphone latency fixture."));
    assert.equal(f.calls.latency, 1);
    assert.equal(f.calls.logs.length, 1);
    assert.ok(!result.details.some(detail => detail.includes("select CABLE Output")));
});

test("a browser diagnostic error stays an error instead of becoming cable success", async () => {
    const error = new Error("Browser voice fixture failed");
    const f = fixture({ transport: "stream", probeError: error });
    await assert.rejects(f.diagnose(), failure => failure === error);
    assert.equal(f.calls.browser, 1);
    assert.equal(f.calls.logs.length, 0);
});

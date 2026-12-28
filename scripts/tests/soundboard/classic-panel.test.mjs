/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const require = createRequire(new URL("../../../package.json", import.meta.url));
const { build } = require("esbuild");
const bundle = build({
    entryPoints: [fileURLToPath(new URL("../../../src/moggcordplugins/soundboardStudio.desktop/Panel.tsx", import.meta.url))],
    bundle: true, write: false, format: "cjs", platform: "browser", target: "es2022",
    external: ["@components/*", "@utils/*", "@webpack/*"], loader: { ".css": "empty" },
    jsxFactory: "React.createElement", jsxFragment: "React.Fragment"
});
const tick = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));
function elements(node) {
    if (Array.isArray(node)) return node.flatMap(elements);
    if (!node || typeof node !== "object") return [];
    return [node, ...elements(node.props?.children)];
}
function text(node) {
    if (Array.isArray(node)) return node.map(text).join("");
    if (node == null || typeof node === "boolean") return "";
    return typeof node === "object" ? text(node.props?.children) : String(node);
}

async function fixture(options = {}) {
    let active;
    const React = { Fragment: Symbol("Fragment"), createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) };
    const common = {
        React,
        useState(initial) {
            const session = active;
            const index = session.cursor++;
            if (!(index in session.hooks)) session.hooks[index] = typeof initial === "function" ? initial() : initial;
            return [session.hooks[index], value => { session.hooks[index] = typeof value === "function" ? value(session.hooks[index]) : value; }];
        },
        useRef(initial) { return common.useState(() => ({ current: initial }))[0]; },
        useEffect(effect, dependencies) {
            const session = active;
            const index = session.cursor++;
            const previous = session.hooks[index];
            if (!previous || dependencies.some((value, position) => value !== previous.dependencies[position]))
                session.effects.push(() => { previous?.cleanup?.(); session.hooks[index] = { dependencies, cleanup: effect() }; });
        }
    };
    const imports = {
        "@webpack/common": common,
        "@components/Button": { Button() {} },
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@utils/css": { classNameFactory: prefix => (...parts) => parts.filter(part => typeof part === "string").map(part => prefix + part).join(" ") }
    };
    const module = { exports: {} };
    const forbidden = () => { throw new Error("Classic panel test attempted network or audio access"); };
    vm.runInNewContext((await bundle).outputFiles[0].text, {
        module, exports: module.exports,
        require(name) { assert(Object.hasOwn(imports, name), `Unexpected UI dependency: ${name}`); return imports[name]; },
        Blob, Set, Date, Number, fetch: forbidden, Audio: forbidden, AudioContext: forbidden
    });
    const calls = [];
    const listeners = new Set();
    let snapshot = {
        settings: {
            sendToVoice: true, microphoneId: "mic", outputDeviceId: "cable", monitorDeviceId: "monitor",
            inputGain: 6, microphoneVolume: 80, microphoneOutputBoost: 4, soundsVolume: 65, musicVolume: 35, masterVolume: 75,
            microphoneEq: Array(10).fill(0), musicEq: Array(10).fill(0), microphonePitchSemitones: 0,
            microphoneSpatialMode: "orbit", microphoneSpatialSpeed: 0.5, microphoneSpatialWidth: 100, microphoneSpatialTilt: 0, microphonePan: 0,
            ...options.settings
        },
        devices: [{ id: "mic", label: "Fixture microphone" }], outputDevices: [{ id: "cable", label: "Fixture cable" }, { id: "monitor", label: "Fixture headphones" }],
        voiceTransport: "stream", microphoneReady: false, sending: false, microphoneMuted: false, busy: false,
        sounds: [{ id: "one", name: "Fixture sound", duration: 1, favorite: false }], slots: ["one", ...Array(11).fill(null)],
        tracks: [{ id: "track", name: "Fixture track", duration: 10 }], currentTrackId: "track", musicPlaying: false, musicTime: 0,
        activeSoundIds: [], inputLevel: 0, outputLevel: 0, status: "Fixture only", ...options.snapshot
    };
    function emit(patch) { snapshot = { ...snapshot, ...patch }; listeners.forEach(listener => listener()); }
    const engine = {
        getSnapshot: () => snapshot,
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        updateSettings(patch) { calls.push(["updateSettings", plain(patch)]); emit({ settings: { ...snapshot.settings, ...patch } }); },
        setSending: forbidden
    };
    for (const name of ["selectMicrophone", "refreshDevices", "startMicrophone", "setMicrophoneMuted", "importSounds", "stopAll", "playSound", "assignSlot", "toggleFavorite", "importMusic", "previousTrack", "toggleMusic", "nextTrack", "seekMusic", "selectTrack"])
        engine[name] = (...args) => { calls.push([name, ...args]); };
    const session = { cursor: 0, hooks: [], effects: [] };
    function render() {
        active = session;
        session.cursor = 0;
        const tree = module.exports.Panel({ engine, onClose: () => calls.push(["close"]), diagnoseVoice: options.diagnoseVoice, searchOnline: options.searchOnline, fetchOnline: options.fetchOnline });
        session.effects.splice(0).forEach(effect => effect());
        active = undefined;
        return tree;
    }
    const find = predicate => { const node = elements(render()).find(predicate); assert(node, "Expected classic UI control was not rendered"); return node; };
    const label = value => find(node => node.props?.["aria-label"] === value);
    const control = value => find(node => typeof node.type === "function" && node.props?.label === value);
    const button = value => find(node => node.type === imports["@components/Button"].Button && text(node) === value);
    function toggle(value) { const node = control(value); node.type(node.props).props.onClick(); }
    function unmount() { session.hooks.forEach(hook => hook?.cleanup?.()); }
    render();
    return { calls, render, find, label, control, button, toggle, emit, unmount, listeners, snapshot: () => snapshot };
}

test("classic layout shows microphone, twelve pads, library, music and voice footer together", async () => {
    const view = await fixture();
    const nodes = elements(view.render());
    assert(nodes.some(node => node.type === "h1" && text(node) === "Soundboard & Music"));
    assert(nodes.some(node => node.type === "header"));
    assert(nodes.some(node => node.type === "aside" && node.props["aria-labelledby"] === "sbst-microphone-title"));
    for (const id of ["sbst-pads-title", "sbst-library-title", "sbst-music-title"])
        assert(nodes.some(node => node.type === "section" && node.props["aria-labelledby"] === id));
    const footer = nodes.find(node => node.type === "footer");
    assert(footer);
    assert(elements(footer).some(node => node.props?.label === "Send to voice"));
    assert.equal(nodes.filter(node => node.type === "article" && node.props["data-tone"] != null).length, 12);
    assert.equal(nodes.some(node => node.type === "nav"), false);
    assert.deepEqual(view.calls, []);
    view.label("Close soundboard").props.onClick();
    assert.deepEqual(view.calls, [["close"]]);
});

test("Send to voice reads and changes the saved preference even while disconnected", async () => {
    const view = await fixture({ settings: { sendToVoice: true }, snapshot: { sending: false } });
    assert.equal(view.control("Send to voice").props.value, true);
    view.toggle("Send to voice");
    await tick();
    assert.equal(view.control("Send to voice").props.value, false);
    assert.deepEqual(view.calls, [["updateSettings", { sendToVoice: false }]]);
    view.emit({ sending: true });
    assert.equal(view.control("Send to voice").props.value, false);
    view.toggle("Send to voice");
    await tick();
    assert.deepEqual(view.calls[1], ["updateSettings", { sendToVoice: true }]);
    assert.equal(view.control("Send to voice").props.value, true);
});

test("saved Send to voice off survives opening and external snapshot refresh without starting audio", async () => {
    const view = await fixture({ settings: { sendToVoice: false }, snapshot: { sending: true } });
    assert.equal(view.control("Send to voice").props.value, false);
    view.emit({ sending: false });
    assert.equal(view.control("Send to voice").props.value, false);
    assert.deepEqual(view.calls, []);
    assert.equal(view.listeners.size, 1);
    view.unmount();
    assert.equal(view.listeners.size, 0);
});

test("microphone, monitoring, mixing, filters and limiter retain their current controls", async () => {
    const view = await fixture({ snapshot: { voiceTransport: "cable" } });
    view.control("Input device").props.onChange("replacement");
    view.label("Refresh audio devices").props.onClick();
    view.label("Start microphone").props.onClick();
    for (const [label, value] of [["Input gain", 12], ["Mic output boost", 8], ["Microphone", 40], ["Sounds", 22], ["Music", 44], ["Master", 55]])
        view.control(label).props.onChange(value);
    for (const label of ["Loud boost", "Noise filter", "Gate", "Compressor", "Master limiter"])
        view.toggle(label);
    view.control("Mixed output").props.onChange("new-cable");
    view.control("Monitor output").props.onChange("new-monitor");
    view.emit({ microphoneReady: true });
    view.toggle("Hear myself");
    view.button("Mute").props.onClick();
    await tick();
    assert.deepEqual(view.calls.slice(0, 3), [["selectMicrophone", "replacement"], ["refreshDevices"], ["startMicrophone"]]);
    const settings = view.snapshot().settings;
    assert.equal(settings.microphoneOutputBoost, 8);
    assert.equal(settings.masterVolume, 55);
    assert.equal(settings.outputDeviceId, "new-cable");
    assert.equal(settings.monitorDeviceId, "new-monitor");
    assert.equal(settings.monitor, true);
    assert.equal(view.calls.at(-1)[0], "setMicrophoneMuted");
});

test("microphone pitch, stereo, EQ and 8D remain accessible in the classic settings popover", async () => {
    const view = await fixture();
    view.label("Microphone settings and equalizer").props.onClick();
    view.toggle("Microphone pitch");
    view.control("Pitch shift").props.onChange(3.3);
    view.toggle("Stereo microphone");
    view.control("Microphone pan").props.onChange(-25);
    view.find(node => node.props?.role === "tab" && text(node) === "Equalizer").props.onClick();
    const eq = view.find(node => typeof node.type === "function" && node.props?.label === "Microphone" && node.props.onPreset);
    eq.props.onPreset([1, 0, 0, 0, 0, 0, 0, 0, 0, -1]);
    view.find(node => node.props?.role === "tab" && text(node) === "8D").props.onClick();
    view.toggle("8D microphone");
    for (const [label, value] of [["8D speed", 2], ["8D width", 75], ["8D tilt", 10]]) view.control(label).props.onChange(value);
    await tick();
    const settings = view.snapshot().settings;
    assert.equal(settings.microphonePitchEnabled, true);
    assert.equal(settings.microphonePitchSemitones, 3.3);
    assert.equal(settings.microphoneStereo, true);
    assert.equal(settings.microphonePan, -25);
    assert.equal(settings.microphoneEqEnabled, true);
    assert.deepEqual(plain(settings.microphoneEq), [1, 0, 0, 0, 0, 0, 0, 0, 0, -1]);
    assert.equal(settings.microphoneSpatialEnabled, true);
    assert.equal(settings.microphoneSpatialSpeed, 2);
    assert.equal(settings.microphoneSpatialWidth, 75);
    assert.equal(settings.microphoneSpatialTilt, 10);
    view.label("Close microphone settings").props.onClick();
    assert.equal(elements(view.render()).some(node => node.props?.role === "tabpanel"), false);
});

test("sound and music actions, queue and independent music EQ still call the current controller", async () => {
    const view = await fixture();
    view.label("Play Fixture sound").props.onClick();
    view.label("Preview Fixture sound in headphones").props.onClick();
    view.label("Favorite Fixture sound").props.onClick();
    view.label("Assign Fixture sound to a pad").props.onClick();
    view.button("Add sound").props.onClick();
    view.button("Open file").props.onClick();
    for (const label of ["Previous track", "Play music", "Next track", "Shuffle music", "Repeat music"]) view.label(label).props.onClick();
    view.label("Music position").props.onChange({ currentTarget: { value: "3" } });
    view.label("Music equalizer").props.onClick();
    view.find(node => typeof node.type === "function" && node.props?.label === "Music" && node.props.onPreset).props.onPreset(Array(10).fill(2));
    view.find(node => node.props?.["aria-expanded"] === false && text(node).startsWith("Queue")).props.onClick();
    view.find(node => typeof node.props?.onClick === "function" && text(node).includes("Fixture track") && node.props.className?.includes("queue-track")).props.onClick();
    view.button("Stop all").props.onClick();
    await tick();
    for (const expected of [["playSound", "one"], ["playSound", "one", true], ["toggleFavorite", "one"], ["assignSlot", 1, "one"], ["importSounds"], ["importMusic"], ["previousTrack"], ["toggleMusic"], ["nextTrack"], ["seekMusic", 3], ["selectTrack", "track"], ["stopAll"]])
        assert(view.calls.some(call => JSON.stringify(call) === JSON.stringify(expected)), `Missing action ${expected[0]}`);
    assert.equal(view.snapshot().settings.musicEqEnabled, true);
    assert.deepEqual(plain(view.snapshot().settings.musicEq), Array(10).fill(2));
});

test("voice diagnostics are still explicit, read-only and shown below the classic output footer", async () => {
    let diagnoses = 0;
    const view = await fixture({ diagnoseVoice: async () => { diagnoses++; return { checkedAt: "2026-01-01T00:00:00Z", status: "unverified", summary: "Current cable diagnostic", details: ["Remote playback is unverified"] }; } });
    assert.equal(diagnoses, 0);
    view.button("Check voice audio").props.onClick();
    await tick();
    assert.equal(diagnoses, 1);
    const result = view.label("Voice stereo diagnostic result");
    assert.match(text(result), /Current cable diagnostic/);
    assert.match(text(result), /Remote playback is unverified/);
    assert.deepEqual(view.calls, []);
});

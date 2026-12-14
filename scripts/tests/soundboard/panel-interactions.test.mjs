/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(new URL("../../../package.json", import.meta.url));
const { build } = require("esbuild");
const bundle = build({
    entryPoints: [fileURLToPath(new URL("../../../src/moggcordplugins/soundboardStudio.desktop/Panel.tsx", import.meta.url))],
    bundle: true, write: false, format: "cjs", platform: "browser", target: "es2022",
    external: ["@components/*", "@utils/*", "@webpack/*"], loader: { ".css": "empty" },
    jsxFactory: "React.createElement", jsxFragment: "React.Fragment"
});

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

const settled = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

async function fixture(options = {}) {
    let active;
    const React = {
        Fragment: Symbol("Fragment"),
        createElement(type, props, ...children) { return { type, props: { ...props, children } }; }
    };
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
            if (!previous || dependencies.some((value, position) => value !== previous.dependencies[position])) {
                session.effects.push(() => { previous?.cleanup?.(); session.hooks[index] = { dependencies, cleanup: effect() }; });
            }
        }
    };
    function renderer(component, props) {
        const session = { cursor: 0, hooks: [], effects: [] };
        return () => {
            active = session;
            session.cursor = 0;
            const tree = component(typeof props === "function" ? props() : props);
            for (const effect of session.effects.splice(0)) effect();
            active = undefined;
            return tree;
        };
    }
    const imports = {
        "@webpack/common": common,
        "@components/Button": { Button() {} },
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@utils/css": { classNameFactory: prefix => (...parts) => parts.filter(part => typeof part === "string").map(part => prefix + part).join(" ") }
    };
    const module = { exports: {} };
    vm.runInNewContext((await bundle).outputFiles[0].text, {
        module, exports: module.exports,
        require(name) { assert(Object.hasOwn(imports, name), `Unexpected UI dependency: ${name}`); return imports[name]; },
        Blob, Set, Date, Number,
        Audio() { throw new Error("UI test attempted audio playback"); },
        AudioContext() { throw new Error("UI test attempted audio capture"); }
    });
    const calls = [];
    const settings = { inputGain: 6, microphoneVolume: 80, microphoneOutputBoost: 0, soundsVolume: 65, musicVolume: 35, masterVolume: 75, microphonePitchEnabled: true, microphonePitchSemitones: 0, microphoneSpatialEnabled: true, microphoneSpatialMode: "orbit", microphoneSpatialSpeed: 0.5, microphoneSpatialWidth: 100, microphoneSpatialTilt: 0, microphonePan: 0 };
    const snapshot = {
        settings, devices: [], outputDevices: [], voiceTransport: "stream", microphoneReady: false,
        sounds: [{ id: "one", name: "One", duration: 1, favorite: false }], slots: ["one", ...Array(11).fill(null)],
        tracks: [], currentTrackId: null, musicPlaying: false, musicTime: 0, activeSoundIds: [],
        inputLevel: 0, outputLevel: 0, sending: false, microphoneMuted: false, busy: false, status: "UI fixture only"
    };
    const engine = {
        getSnapshot: () => snapshot, subscribe: () => () => {},
        assignSlot: (...args) => calls.push(["assignSlot", ...args]),
        stopAll: () => calls.push(["stopAll"]),
        previewOnlineSound: async (...args) => { calls.push(["preview", ...args]); },
        importOnlineSound: async (...args) => { calls.push(["import", ...args]); return "added"; }
    };
    const render = renderer(module.exports.Panel, { engine, ...options });
    const find = predicate => {
        const node = elements(render()).find(predicate);
        assert(node, "Expected UI control was not rendered");
        return node;
    };
    const byLabel = label => find(node => node.props?.["aria-label"] === label);
    const button = label => find(node => node.type === imports["@components/Button"].Button && text(node) === label);
    return { calls, render, renderer, find, byLabel, button };
}

test("starting or replacing a pad assignment from Online opens Local and assigns the requested pad", async () => {
    for (const [label, pad] of [["Assign sound to pad 3", 2], ["Replace sound in pad 1", 0]]) {
        const view = await fixture();
        view.button("Online").props.onClick();
        assert(view.byLabel("Search online sounds"));
        view.byLabel(label).props.onClick();
        assert.equal(view.button("Local").props["aria-pressed"], true);
        assert(elements(view.render()).some(node => node.props?.role === "status" && text(node).includes(`pad ${pad + 1}`)));
        view.byLabel("Assign One to a pad").props.onClick();
        assert.deepEqual(view.calls, [["assignSlot", pad, "one"]]);
    }
});

test("Stop all cancels an online preview waiting for its download, but keeps an explicit import", async () => {
    for (const preview of [true, false]) {
        const download = deferred();
        const searches = [];
        const view = await fixture({ searchOnline: async query => { searches.push(query); return [{ id: "bell", name: "Bell", url: "https://www.myinstants.com/media/sounds/bell.mp3" }]; }, fetchOnline: () => download.promise });
        assert.deepEqual(searches, []);
        view.button("Online").props.onClick();
        view.byLabel("Search online sounds").props.onChange({ currentTarget: { value: "bell" } });
        view.button("Search").props.onClick();
        await settled();
        view.byLabel(preview ? "Preview Bell in headphones" : "Add Bell to soundboard").props.onClick();
        view.button("Stop all").props.onClick();
        download.resolve(new Blob(["mock"]));
        await settled();
        assert.equal(view.calls.filter(call => call[0] === "stopAll").length, 1);
        assert.equal(view.calls.filter(call => call[0] === "preview").length, 0);
        assert.equal(view.calls.filter(call => call[0] === "import").length, preview ? 0 : 1);
    }
});

test("fractional manual values commit once on Enter and Escape cancels the draft", async () => {
    const view = await fixture();
    view.byLabel("Microphone settings and equalizer").props.onClick();
    const slider = view.find(node => node.props?.label === "Pitch shift" && typeof node.type === "function");
    const values = [];
    let value = slider.props.value;
    const render = view.renderer(slider.type, () => ({ ...slider.props, value, onChange(next) { values.push(next); value = next; } }));
    const input = () => elements(render()).find(node => node.type === "input" && node.props.type === "number");
    const key = name => ({ key: name, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } });
    input().props.onFocus();
    input().props.onChange({ currentTarget: { value: "3.26" } });
    assert.deepEqual(values, []);
    input().props.onKeyDownCapture(key("Enter"));
    input().props.onBlur();
    assert.deepEqual(values, [3.3]);
    input().props.onChange({ currentTarget: { value: "-12" } });
    const escape = key("Escape");
    input().props.onKeyDownCapture(escape);
    input().props.onBlur();
    assert.deepEqual(values, [3.3]);
    assert.equal(escape.prevented, true);
    assert.equal(escape.stopped, true);
});

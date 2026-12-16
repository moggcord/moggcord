/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(new URL("../../../package.json", import.meta.url));
const { build } = require("esbuild");

const bundle = build({
        entryPoints: [fileURLToPath(new URL("../../../src/moggcordplugins/soundboardStudio.desktop/index.tsx", import.meta.url))],
        bundle: true, write: false, format: "cjs", platform: "browser", target: "es2022",
        external: ["@api/*", "@components/*", "@utils/*", "@webpack/*", "@webpack"],
        loader: { ".css": "empty" },
        jsxFactory: "VencordCreateElement", jsxFragment: "VencordFragment",
        inject: [fileURLToPath(new URL("../../../scripts/build/inject/react.mjs", import.meta.url))]
    });

async function fixture({ persist = async () => {}, directVoice = false } = {}) {
    const pluginStore = { directVoice };
    const result = await bundle;
    const module = { exports: {} };
    const unexpected = label => () => { throw new Error(`Unexpected bootstrap side effect: ${label}`); };
    const common = { React: new Proxy({}, { get: unexpected("accessing React") }) };
    const settings = { plugins: { SoundboardStudio: { enabled: true } } };
    const calls = { saved: [], reloads: 0, errors: [], logs: [] };
    const imports = {
        "@api/DataStore": { get: unexpected("reading saved files"), set: unexpected("saving files") },
        "@api/Settings": { Settings: settings, SettingsStore: { plain: settings }, definePluginSettings: definition => ({ definition, store: pluginStore }) },
        "@api/UserArea": { UserAreaButton() {} },
        "@components/Button": { Button() {} },
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@components/Paragraph": { Paragraph() {} },
        "@utils/css": { classNameFactory: prefix => suffix => prefix + suffix },
        "@utils/Logger": { Logger: class {
            info(...args) { calls.logs.push(args); }
            warn(...args) { calls.logs.push(args); }
            error(...args) { calls.errors.push(args); }
            debug(...args) { calls.logs.push(args); }
        } },
        "@utils/modal": {},
        "@utils/types": { __esModule: true, default: plugin => plugin, OptionType: { BOOLEAN: "boolean" } },
        "@webpack/common": common
    };
    vm.runInNewContext(result.outputFiles[0].text, {
        module, exports: module.exports,
        require(name) { assert(Object.hasOwn(imports, name), `Unexpected dependency ${name}`); return imports[name]; },
        Vencord: undefined,
        VencordNative: { settings: { set(value, path) { calls.saved.push({ value, path, enabled: value.plugins.SoundboardStudio.enabled }); return persist(); } } },
        location: { reload() { calls.reloads++; } },
        window: { addEventListener: unexpected("adding a window listener"), removeEventListener() {} },
        navigator: { mediaDevices: { getUserMedia: unexpected("microphone capture"), enumerateDevices: unexpected("device enumeration") } },
        Audio: unexpected("audio playback"), AudioContext: unexpected("audio context"),
        setInterval: unexpected("interval"), setTimeout: unexpected("timeout"),
        console: { info: unexpected("unexpected console output"), warn() {}, error() {} }
    });
    return { plugin: module.exports.default, calls, settings, pluginStore };
}

test("the complete plugin imports before Discord React without capture, playback, timers or activation", async () => {
    const { plugin, calls } = await fixture();
    assert.equal(plugin.name, "SoundboardStudio");
    assert.equal(plugin.enabledByDefault, false);
    assert.equal(typeof plugin.start, "function");
    assert.equal(typeof plugin.stop, "function");
    assert.equal(calls.saved.length, 0);
    assert.equal(calls.reloads, 0);
});

test("Discord's native voice engine, and with it screen sharing, stays unless direct voice is opted into", async () => {
    const { plugin, pluginStore } = await fixture();
    assert.equal(plugin.settings.definition.directVoice.default, false);
    assert.equal(plugin.settings.definition.directVoice.restartNeeded, true);
    assert.ok(plugin.patches.length > 0);
    assert.ok(plugin.patches.every(patch => patch.predicate() === false));
    pluginStore.directVoice = true;
    assert.ok(plugin.patches.every(patch => patch.predicate() === true));
});

test("native recovery saves the disabled setting before a single renderer reload", async () => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const { plugin, settings, calls } = await fixture({ persist: () => pending });
    plugin.fallbackToNativeVoice("DAVE initialization failed");
    plugin.fallbackToNativeVoice("second error from the same failed engine");
    assert.equal(settings.plugins.SoundboardStudio.enabled, false);
    assert.equal(calls.saved.length, 1);
    assert.equal(calls.saved[0].enabled, false);
    assert.equal(calls.saved[0].path, "plugins.SoundboardStudio.enabled");
    assert.equal(calls.reloads, 0);
    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.reloads, 1);
    assert.equal(calls.errors.length, 0);
});

test("failed recovery persistence is reported without a reload loop", async () => {
    const { plugin, calls } = await fixture({ persist: async () => { throw new Error("IPC unavailable"); } });
    plugin.fallbackToNativeVoice("DAVE initialization failed");
    await new Promise(resolve => setImmediate(resolve));
    plugin.fallbackToNativeVoice("repeat");
    assert.equal(calls.saved.length, 1);
    assert.equal(calls.reloads, 0);
    assert.equal(calls.errors.length, 1);
});

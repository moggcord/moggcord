/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { build } from "esbuild";

async function load(entry, mocks, globals = {}) {
    const { outputFiles } = await build({
        entryPoints: [entry], bundle: true, platform: "node", format: "cjs", write: false,
        plugins: [{ name: "test-boundaries", setup(builder) {
            builder.onResolve({ filter: /./ }, args => args.path in mocks ? { path: args.path, external: true } : undefined);
        } }]
    });
    const module = { exports: {} };
    vm.runInNewContext(outputFiles[0].text, { require: name => mocks[name], module, exports: module.exports, crypto, ...globals });
    return module.exports;
}

const Logger = { Logger: class { warn() {} error() {} } };

function setup() {
    const Plugins = { Live: {}, Patched: { patches: [{}] }, Other: {}, Core: { required: true }, SomeAPI: {} };
    const plugins = { Live: { enabled: true }, Patched: { enabled: false }, Other: { enabled: false }, Core: { enabled: true }, SomeAPI: { enabled: true } };
    const calls = [];
    const isChoosablePlugin = name => name in Plugins && !Plugins[name].required && !name.endsWith("API");
    return {
        plugins, calls, mocks: {
            "~plugins": { __esModule: true, default: Plugins }, "@utils/Logger": Logger,
            "@api/PluginManager": {
                isPluginEnabled: name => plugins[name]?.enabled,
                pluginRequiresRestart: plugin => !!plugin.patches, startDependenciesRecursive: () => ({ restartNeeded: false, failures: [] }),
                startPlugin: plugin => { calls.push(["start", plugin]); return plugin.started = true; }, stopPlugin: plugin => { calls.push(["stop", plugin]); plugin.started = false; return true; }
            },
            "@api/SafeMode": { IS_SAFE_MODE: false, isChoosablePlugin, getChosenPlugins: () => Object.keys(plugins).filter(name => plugins[name].enabled && isChoosablePlugin(name)) },
            "@api/Settings": { Settings: { plugins, pluginProfiles: [] } },
            "@api/SettingsSnapshots": { takeSnapshot: async kind => calls.push(["snapshot", kind]) }
        }
    };
}

test("switching a profile saves a snapshot first, then changes only the plugins that differ", async () => {
    const { plugins, calls, mocks } = setup();
    const profiles = await load("src/api/PluginProfiles.ts", mocks);
    const { Settings } = mocks["@api/Settings"];
    mocks["~plugins"].default.Live.started = true;

    profiles.saveCurrentAsProfile("Work");
    const [work] = Settings.pluginProfiles;
    assert.deepEqual([...work.plugins], ["Live"]);

    const gaming = { id: "2", name: "Gaming", plugins: ["Other", "Core", "SomeAPI", "Removed"] };
    assert.deepEqual(JSON.parse(JSON.stringify(profiles.previewProfile(gaming))), { on: ["Other"], off: ["Live"] });
    assert.equal(await profiles.switchToProfile(gaming), false);
    assert.deepEqual(calls.map(([name]) => name), ["snapshot", "stop", "start"]);
    assert.deepEqual([plugins.Live.enabled, plugins.Other.enabled, plugins.Core.enabled, plugins.SomeAPI.enabled], [false, true, true, true]);

    assert.equal(await profiles.switchToProfile({ ...gaming, plugins: ["Patched"] }), true);
    assert.deepEqual([plugins.Patched.enabled, plugins.Other.enabled], [true, false]);

    profiles.updateProfile(work.id, { name: "Home" });
    assert.equal(Settings.pluginProfiles[0].name, "Home");
    profiles.deleteProfile(work.id);
    assert.equal(Settings.pluginProfiles.length, 0);
});

test("only plugins that are on count as a conflict, in both directions", async () => {
    const { mocks, plugins } = setup();
    const { getEnabledConflicts } = await load("src/api/PluginConflicts.ts", mocks);
    plugins.ChannelTabs = { enabled: true };
    assert.deepEqual([...getEnabledConflicts("RecentChannelSwitcher")], ["ChannelTabs"]);
    assert.deepEqual([...getEnabledConflicts("ChannelTabs")], []);
    assert.deepEqual([...getEnabledConflicts("Live")], []);
});

test("going back also resets settings that had no value yet, and keeps keys, newer plugins and the way forward", async () => {
    const store = new Map(), written = [];
    const PlainSettings = { useQuickCss: true, plugins: { Zoom: { enabled: true, size: 160 }, Upload: { enabled: false } } };
    const before = JSON.parse(JSON.stringify(PlainSettings));
    const snapshots = await load("src/api/SettingsSnapshots.ts", {
        "@api/DataStore": { get: async key => store.get(key), set: async (key, value) => store.set(key, value) },
        "@api/Settings": { PlainSettings },
        "~plugins": { __esModule: true, default: {}, ExcludedPlugins: {} },
        "@components/settings/tabs/sync/ImportPreview": {},
        "@utils/i18n": { t: text => text }, "@utils/Logger": Logger, "@utils/web": {},
        "@webpack/common": { Toasts: { Type: {} } }, "..": { DataStore: {} }
    }, { VencordNative: { settings: { get: () => PlainSettings, set: async settings => written.push(JSON.stringify(settings)) }, quickCss: { get: async () => "" } } });

    await snapshots.createSnapshot("config");
    Object.assign(PlainSettings.plugins, { Zoom: { enabled: true, size: 300, square: true }, Upload: { enabled: true, ziplineToken: "secret", autoSend: true }, New: { enabled: true, mode: "bold" } });
    const changed = JSON.parse(JSON.stringify(PlainSettings));

    await snapshots.restoreSnapshot((await snapshots.listSnapshots())[0].id);
    assert.deepEqual(PlainSettings.plugins, { ...before.plugins, Upload: { enabled: false, ziplineToken: "secret" }, New: changed.plugins.New });
    assert.equal(written.at(-1), JSON.stringify(PlainSettings));

    const [forward] = await snapshots.listSnapshots();
    assert.equal(forward.kind, "restore");
    await snapshots.restoreSnapshot(forward.id);
    assert.deepEqual(PlainSettings, changed);
});

test("snapshots keep seven daily copies, never touch the ones taken by hand early, and can be put back", async () => {
    const store = new Map(), imported = [];
    let now = 1_000;
    const snapshots = await load("src/api/SettingsSnapshots.ts", {
        "@api/DataStore": { get: async key => store.get(key), set: async (key, value) => store.set(key, value) },
        "@api/Settings": { PlainSettings: { plugins: { Live: { enabled: true }, Other: { enabled: false } } } },
        "@api/SettingsSync/offline": { exportSettings: async options => JSON.stringify({ options, settings: {} }), importSettings: async data => imported.push(data), stripSensitiveData: settings => settings },
        "@utils/Logger": Logger
    }, { Date: { now: () => now }, VencordNative: { settings: { set: async () => { } } } });

    await snapshots.takeSnapshot("manual");
    for (let day = 0; day < 10; day++) {
        now += 24 * 60 * 60_000;
        await snapshots.maybeTakeDailySnapshot();
        await snapshots.maybeTakeDailySnapshot();
    }
    const list = await snapshots.listSnapshots();
    assert.equal(list.filter(({ kind }) => kind === "daily").length, 7);
    assert.equal(list.filter(({ kind }) => kind === "manual").length, 1);
    assert.equal(list[0].pluginsOn, 1);
    assert.equal("data" in list[0], false);

    await snapshots.restoreSnapshot(list.at(-1).id);
    assert.deepEqual(JSON.parse(imported[0]).options, { minify: true, syncDataStore: false });
    assert.equal((await snapshots.listSnapshots())[0].kind, "restore");
    await assert.rejects(snapshots.restoreSnapshot("gone"));
    await snapshots.deleteSnapshot(list[0].id);
    assert.equal((await snapshots.listSnapshots()).some(({ id }) => id === list[0].id), false);
});

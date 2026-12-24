/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const external = [/^\.\/utils\/constants$/, /^@api\/Settings$/, /^@utils\/native$/, /^@webpack\/patcher$/, /^~plugins$/, /^@shared\/IpcEvents$/, /^@utils\/Logger$/];
const bundle = async entry => (await build({
    entryPoints: [entry], bundle: true, platform: "node", format: "cjs", write: false, define: { IS_REPORTER: "false", IS_WEB: "false" },
    plugins: [{ name: "test-boundaries", setup(builder) {
        builder.onResolve({ filter: /./ }, args => external.some(name => name.test(args.path)) ? { path: args.path, external: true } : undefined);
    } }], external: ["electron"]
})).outputFiles[0].text;
const [mainCode, rendererCode, fileCode, settingsCode] = await Promise.all(["src/main/bootGuard.ts", "src/api/SafeMode.ts", "src/main/utils/durableFile.ts", "src/main/settings.ts"].map(bundle));

const IpcEvents = { BOOT_BEGIN: "begin", BOOT_CONFIRM: "confirm", BOOT_REPORT_CRASH: "crash", BOOT_REQUEST_SAFE_MODE: "request" };
const run = (code, mocks, globals = {}) => {
    const module = { exports: {} };
    vm.runInNewContext(code, { require: name => mocks[name] ?? require(name), module, exports: module.exports, process, URL, console: { error() {} }, setImmediate: callback => callback(), clearTimeout() {}, Error, ...globals });
    return module.exports;
};

function setup(t) {
    const directory = fs.mkdtempSync(join(tmpdir(), "moggcord-safe-mode-test-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const plugins = { Good: {}, Broken: {}, Needed: { required: true }, SomeAPI: {} };
    const settings = { plugins: { Good: { enabled: true }, Broken: { enabled: false }, Needed: { enabled: true }, SomeAPI: { enabled: true } } };

    function start(url = "https://discord.com/app") {
        const handlers = new Map(), timers = [], relaunches = [];
        run(mainCode, { "./utils/constants": { SETTINGS_DIR: directory }, "@shared/IpcEvents": { IpcEvents }, electron: { ipcMain: { on: (name, handler) => handlers.set(name, handler), handle: (name, handler) => handlers.set(name, handler) } } });
        const sender = Object.assign(new EventEmitter(), { getURL: () => url });
        const invoke = async (name, ...args) => handlers.get(name)({ sender }, ...args);
        const begin = () => { const event = { sender }; handlers.get("begin")(event); return event.returnValue; };
        const renderer = run(rendererCode, {
            "@api/Settings": { PlainSettings: settings }, "@utils/native": { relaunch: () => relaunches.push(true) }, "@utils/Logger": { Logger: class { error() {} } },
            "@webpack/patcher": { getFactoryPatchedBy: id => id === "42" ? new Set(["Broken"]) : undefined }, "~plugins": plugins
        }, { VencordNative: { boot: { begin, confirm: names => invoke("confirm", names), reportCrash: names => invoke("crash", names), requestSafeMode: () => invoke("request") } }, setTimeout: callback => timers.push(callback), clearTimeout: id => { timers[id - 1] = undefined; } });
        const stayUp = () => timers.at(-1)?.();
        return { ...renderer, sender, relaunches, stayUp, begin };
    }
    return { directory, settings, start };
}

test("three failed starts lead to one start without plugins, which clears the count", t => {
    const { settings, start } = setup(t);
    const good = start();
    good.watchStart();
    good.stayUp();

    settings.plugins.Broken.enabled = true;
    for (let failed = 0; failed < 3; failed++) assert.equal(start().IS_SAFE_MODE, false);

    const safe = start();
    assert.equal(safe.IS_SAFE_MODE, true);
    assert.equal(safe.bootState.reason, "crashes");
    assert.equal(safe.bootState.failedStarts, 3);
    assert.deepEqual([...safe.getPluginsChangedSinceGoodStart()], ["Broken"]);
    safe.watchStart();
    safe.stayUp();
    assert.equal(start().IS_SAFE_MODE, false);
});

test("a crash names the plugins behind it and only counts as good after Discord recovered", t => {
    const { start } = setup(t);
    const crashed = start();
    let good = 0;
    crashed.watchStart(() => good++);
    crashed.noteCrash(Object.assign(new Error("crash"), { stack: "at file:///WebpackModule42:3:1\nat file:///WebpackModule7:1:1" }));
    crashed.stayUp();
    assert.equal(good, 0);
    assert.deepEqual([...start().bootState.suspects], ["Broken"]);

    const recovered = start();
    recovered.watchStart(() => good++);
    recovered.noteCrash("no stack");
    recovered.noteRecovered();
    recovered.stayUp();
    assert.equal(good, 1);
    assert.deepEqual([...start().bootState.suspects], []);
});

test("safe mode can be asked for once, and signed out starts never count", async t => {
    const { start } = setup(t);
    const normal = start();
    await normal.restartInSafeMode();
    assert.equal(normal.relaunches.length, 1);
    assert.equal(start().bootState.reason, "manual");
    assert.equal(start().IS_SAFE_MODE, false);

    const { start: signedOut } = setup(t);
    for (let count = 0; count < 5; count++) assert.equal(signedOut("https://discord.com/login").IS_SAFE_MODE, false);
    for (let count = 0; count < 5; count++) {
        const page = signedOut();
        assert.equal(page.IS_SAFE_MODE, false);
        page.sender.emit("did-navigate-in-page", {}, "https://discord.com/login", true);
    }
});

test("popouts share the state of the main page instead of counting as starts", t => {
    const { start } = setup(t);
    const main = start();
    main.sender.getURL = () => "https://discord.com/popout";
    for (let count = 0; count < 5; count++) assert.equal(main.begin().safeMode, false);
    assert.equal(start().bootState.failedStarts, 1);
});

test("a damaged file falls back to its last good copy, and saving never leaves half a file", t => {
    const { directory } = setup(t);
    const { readJsonDurably, writeFileDurably } = run(fileCode, {});
    const file = join(directory, "settings.json");
    assert.equal(readJsonDurably(file), null);

    writeFileDurably(file, JSON.stringify({ version: 1 }));
    writeFileDurably(file, JSON.stringify({ version: 2 }));
    assert.equal(readJsonDurably(file).version, 2);
    fs.writeFileSync(file, '{"version": 3, "plug');
    assert.equal(readJsonDurably(file).version, 1);
    assert.equal(fs.readFileSync(`${file}.damaged`, "utf8"), '{"version": 3, "plug');
    assert.deepEqual(fs.readdirSync(directory).filter(name => name.endsWith(".tmp")), []);
});

test("a setting changed right before Discord closes is still written, and nothing is written twice", t => {
    const directory = fs.mkdtempSync(join(tmpdir(), "moggcord-settings-test-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const app = new EventEmitter(), handlers = new Map(), timers = [];
    const files = { SETTINGS_FILE: join(directory, "settings.json"), NATIVE_SETTINGS_FILE: join(directory, "native-settings.json") };
    const { NativeSettings } = run(settingsCode, {
        electron: { app, ipcMain: { on() {}, handle: (name, handler) => handlers.set(name, handler) } },
        "./utils/constants": { ...files, SETTINGS_DIR: directory, DATA_DIR: directory, CLIENT_IDENTITY: { channel: "stable" } },
        "@shared/IpcEvents": { IpcEvents: { GET_SETTINGS_DIR: "dir", GET_SETTINGS: "get", SET_SETTINGS: "set" } }
    }, { setTimeout: callback => timers.push(callback) });
    const read = file => JSON.parse(fs.readFileSync(file, "utf8"));

    handlers.get("set")(null, { plugins: { Good: { enabled: true } } });
    assert.equal(fs.existsSync(files.SETTINGS_FILE), false);
    app.emit("quit");
    assert.equal(read(files.SETTINGS_FILE).plugins.Good.enabled, true);
    assert.equal(fs.existsSync(files.NATIVE_SETTINGS_FILE), false);

    fs.writeFileSync(files.SETTINGS_FILE, '{"edited":"by hand"}');
    app.emit("quit");
    assert.equal(read(files.SETTINGS_FILE).edited, "by hand");

    NativeSettings.store.customCspRules = { "example.com": ["img-src"] };
    timers.at(-1)();
    assert.deepEqual(read(files.NATIVE_SETTINGS_FILE).customCspRules, { "example.com": ["img-src"] });
});

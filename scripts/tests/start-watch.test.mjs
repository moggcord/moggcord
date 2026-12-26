/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import vm from "node:vm";
import { build } from "esbuild";

const require = createRequire(import.meta.url);

async function bundle(entry, external = []) {
    const { outputFiles } = await build({
        entryPoints: [entry], bundle: true, platform: "node", format: "cjs", write: false,
        define: { VERSION: '"1.2.3"', IS_DISCORD_DESKTOP: "true", IS_VESKTOP: "false", IS_EQUIBOP: "false", IS_DEV: "false" },
        external: ["electron", "electron/renderer", "electron/main", "original-fs"],
        plugins: [{ name: "test-boundaries", setup(builder) {
            builder.onResolve({ filter: /.*/ }, args => external.includes(args.path) ? { path: args.path, external: true } : null);
        } }]
    });
    return outputFiles[0].text;
}

function load(code, mocks, globals = {}) {
    const module = { exports: {} };
    vm.runInNewContext(code, {
        module, exports: module.exports, require: name => mocks[name] ?? require(name), process, URL, console: { log() { }, warn() { }, error() { } }, ...globals
    });
    return module.exports;
}

const [viewCode, otherCode, watchCode, relaunchCode, preloadCode, cspCode] = await Promise.all([
    bundle("src/shared/startView.ts"),
    bundle("src/main/otherDiscord.ts"),
    bundle("src/main/startWatch.ts", ["./bootGuard", "./crashLog", "./otherDiscord", "./splashOverlay", "./utils/relaunch"]),
    bundle("src/main/utils/relaunch.ts"),
    bundle("src/preload.ts"),
    bundle("src/main/csp/index.ts", ["@main/settings", "./manager"])
]);

const view = load(viewCode, {});
const plain = value => JSON.parse(JSON.stringify(value));
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

const checking = { status: "checking-for-updates" };
const downloading = progress => ({ status: "downloading-updates", downloads: { current: 1, total: 2, progress, started: true, complete: false }, installs: { current: 0, total: 2, progress: 0 } });
const installing = { status: "installing-updates", downloads: { current: 2, total: 2, progress: 100, started: true, complete: true }, installs: { current: 1, total: 2, progress: 30 } };
const failed = seconds => ({ status: "update-failure", seconds });
const launching = { status: "launching" };

test("reads every state Discord tells its start window", () => {
    const read = raw => plain(view.readSplashState(raw));
    assert.deepEqual(read(checking), { step: "checking", current: 0, total: 0, percent: null, seconds: 0 });
    assert.deepEqual(read(downloading(41.6)), { step: "downloading", current: 1, total: 2, percent: 42, seconds: 0 });
    assert.deepEqual(read(installing), { step: "installing", current: 1, total: 2, percent: 30, seconds: 0 });
    assert.deepEqual(read(failed(7)), { step: "retrying", current: 0, total: 0, percent: null, seconds: 7 });
    assert.equal(read(launching).step, "starting");
    // The updater for Linux and older versions only reports a percentage
    assert.deepEqual(read({ status: "downloading-updates", progress: 250 }), { step: "downloading", current: 0, total: 0, percent: 100, seconds: 0 });
    for (const odd of [undefined, null, "launching", 5, {}, { status: "something new" }]) assert.equal(read(odd).step, "checking");
});

test("only speaks up when a start is really stuck", () => {
    const { QUIET_LIMITS, FIRST_VIEW, readSplashState, troubleOf } = view;
    const trouble = (state, clock = {}) => troubleOf({ view: state ? readSplashState(state) : FIRST_VIEW, unchanged: 0, failures: 0, page: "none", other: "none", damaged: false, ...clock });

    assert.equal(trouble(checking, { unchanged: QUIET_LIMITS.checking - 1 }), null);
    assert.equal(trouble(checking, { unchanged: QUIET_LIMITS.checking }), "update");
    assert.equal(trouble(downloading(5), { unchanged: QUIET_LIMITS.downloading - 1 }), null);
    assert.equal(trouble(downloading(5), { unchanged: QUIET_LIMITS.downloading }), "update");
    assert.equal(trouble(failed(5), { failures: 2, unchanged: 60_000 }), null, "Discord tries again by itself");
    assert.equal(trouble(failed(5), { failures: 3 }), "update");
    assert.equal(trouble(checking, { failures: 3 }), "update", "the hint stays while Discord tries again");
    assert.equal(trouble(downloading(5), { failures: 3 }), null, "a running download is no trouble");
    assert.equal(trouble(launching, { page: "loading", unchanged: QUIET_LIMITS.starting }), "slow");
    assert.equal(trouble(launching, { page: "loaded", unchanged: QUIET_LIMITS.page - 1 }), null);
    assert.equal(trouble(launching, { page: "loaded", unchanged: QUIET_LIMITS.page }), "page");
    assert.equal(trouble(launching, { other: "found" }), "blocked");
    assert.equal(trouble(launching, { other: "stuck" }), "stuck");
    assert.equal(trouble(launching, { damaged: true, other: "found" }), "damaged");
});

test("says the same in every language", () => {
    const { START_TEXTS, describeStart, readSplashState } = view;
    const holes = text => (text.match(/\{\w+\}/g) ?? []).sort().join();
    for (const [locale, texts] of Object.entries(START_TEXTS)) {
        assert.deepEqual(Object.keys(texts).sort(), Object.keys(START_TEXTS.en).sort(), locale);
        for (const [key, text] of Object.entries(texts)) assert.equal(holes(text), holes(START_TEXTS.en[key]), `${locale}.${key}`);
        for (const trouble of ["blocked", "stuck", "update", "page", "damaged", "slow"]) {
            const shown = describeStart(readSplashState(failed(3)), trouble, locale);
            assert(shown.hint && shown.buttons.length && shown.buttons.every(button => button.label), `${locale} ${trouble}`);
        }
        assert.match(texts.damaged, /Repair/, "the installer is in English");
    }
    assert.equal(describeStart(readSplashState(downloading(12)), null, "de-DE").status, "Discord-Update 1 von 2 wird geladen");
    assert.equal(describeStart(readSplashState(downloading(12)), null, "de-DE").percent, 12);
    assert.equal(describeStart(readSplashState(launching), null, "ja").status, "Starting Discord");
    assert.equal(describeStart(readSplashState(launching), "blocked", "en-US").status, "", "the start isn't going on");
});

test("finds the Discord that blocks this one and no other", () => {
    const { findBlockers } = load(otherCode, { electron: { app: {} } });
    const root = "C:\\Users\\Ünal Test\\AppData\\Local", folder = "C:\\Users\\Ünal Test\\AppData\\Roaming\\discord";
    const own = { pid: 10, path: `${root}\\Discord\\app-1.0.2\\Discord.exe`, userData: folder };
    const discord = (pid, parent, command = "", path = own.path) => ({ pid, parent, path, command: `"${path}" ${command}` });
    const find = (running, self = own) => plain(findBlockers([discord(self.pid, 1, "", self.path), discord(11, self.pid, `--type=gpu-process --user-data-dir="${folder}"`, self.path), ...running], self)).sort((a, b) => a - b);
    const child = (pid, parent, data = folder, path) => discord(pid, parent, `--type=renderer --user-data-dir="${data}"`, path);

    assert.deepEqual(find([]), []);
    assert.deepEqual(find([discord(20, 1), child(21, 20), discord(22, 20, `--type=crashpad-handler "--user-data-dir=${folder}"`)]), [20, 21, 22]);
    assert.deepEqual(find([child(31, 999)]), [31], "a part whose main process is gone still holds the folder");
    assert.deepEqual(find([discord(40, 1, "", `${root}\\Discord\\app-1.0.1\\Discord.exe`)]), [40], "an older version");
    assert.deepEqual(find([discord(41, 1, "", `${root}\\Discord\\phoenix-2.0.1\\Discord.exe`)]), [41], "Discord's new client");
    assert.deepEqual(find([discord(50, 1, "", `${root}\\DiscordPTB\\app-1.0.2\\Discord.exe`), discord(51, 1, "", `${root}\\DiscordCanary\\app-1.0.2\\DiscordCanary.exe`)]), [], "other channels");
    assert.deepEqual(find([discord(60, 1, '--user-data-dir="D:\\second"'), child(61, 60, "D:\\second")]), [], "another folder");
    assert.deepEqual(find([discord(70, 1, `--type=crashpad-handler "--user-data-dir=${folder}"`), discord(71, 1, "--type=relauncher")]), [], "these end by themselves");
    assert.deepEqual(find([discord(80, 1)], { ...own, userData: "D:\\second" }), [], "this one uses another folder");
});

class Session {
    cleared = [];
    clearStorageData(options) { this.cleared.push(options?.storages?.join() ?? "all"); return this.blocked ? new Promise(() => { }) : Promise.resolve("cleared"); }
    clearCodeCaches() { this.cleared.push("code"); return this.blocked ? new Promise(() => { }) : Promise.resolve("cleared"); }
}

async function start(t, { others = [], blocked = false, closes = true, visible = true, argv = ["Discord.exe"] } = {}) {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
    const app = Object.assign(new EventEmitter(), { getVersion: () => "1.0.1", getLocale: () => "en-US", getPath: () => "C:\\data", whenReady: () => Promise.resolve() });
    const defaultSession = Object.assign(new Session(), { blocked });
    const ipcMain = new EventEmitter(), log = [], relaunches = [], ended = [], safeMode = [], shown = [];
    const running = new Set(others);
    let click, looked = 0;

    const mocks = {
        electron: { app, ipcMain, session: { defaultSession } },
        "./bootGuard": { requestSafeMode: () => safeMode.push(true) },
        "./crashLog": { crashLog: line => log.push(line) },
        "./otherDiscord": {
            findOtherDiscord: async () => { looked++; return [...running]; },
            endProcesses: async pids => { ended.push(...pids); if (closes) running.clear(); return closes; },
            isRunning: pid => running.has(pid)
        },
        "./splashOverlay": { installMoggcordSplashOverlay: (_, onAction) => { click = onAction; }, renderSplash: (_, content) => shown.push(plain(content)) },
        "./utils/relaunch": { relaunchApp: args => relaunches.push(args && plain(args)) }
    };
    const watch = load(watchCode, mocks, {
        Date, setTimeout: (...args) => setTimeout(...args), clearTimeout: timer => clearTimeout(timer), setInterval: (...args) => setInterval(...args), clearInterval: timer => clearInterval(timer),
        process: { ...process, argv, platform: "win32" }
    });

    const window = () => {
        const sent = [];
        const webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false, sent, send(...args) { assert.equal(this, webContents); sent.push(args); } });
        return Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false, isVisible: () => win.visible, showInactive: () => { win.visible = true; } });
    };
    const win = Object.assign(window(), { visible });
    const main = window();

    watch.watchStart();
    await settle();
    watch.watchSplashWindow(win);
    win.webContents.emit("dom-ready");
    watch.watchMainWindow(main, "C:\\moggcord\\preload.js");

    return {
        app, ipcMain, main, win, session: defaultSession, log, relaunches, ended, safeMode, running,
        looked: () => looked, last: () => shown.at(-1), click: action => { click(action); return settle(); },
        tell: state => win.webContents.send("DISCORD_SPLASH_UPDATE_STATE", state),
        wait: async seconds => { for (let i = 0; i < seconds; i++) { t.mock.timers.tick(1000); await settle(); } },
        ready: () => ipcMain.emit("DISCORD_APP_ASYNC_INDEX_TSX_LOADED", {})
    };
}

test("shows what Discord does and passes everything on to its own window", async t => {
    const { last, log, tell, wait, win, ready } = await start(t);
    assert.equal(last().status, "Checking for Discord updates");
    tell(downloading(12));
    assert.deepEqual([last().status, last().percent, last().hint], ["Downloading Discord update 1 of 2", 12, ""]);
    tell(failed(5));
    assert.equal(last().status, "Update failed, trying again in 5 s");
    await wait(3);
    assert.equal(last().status, "Update failed, trying again in 2 s");
    tell(launching);
    assert.equal(last().status, "Starting Discord");
    win.webContents.send("SOMETHING_ELSE", 1, 2);
    assert.deepEqual(win.webContents.sent.map(([channel]) => channel), [...Array(3).fill("DISCORD_SPLASH_UPDATE_STATE"), "SOMETHING_ELSE"]);

    ready();
    const before = last();
    await wait(300);
    assert.equal(last(), before, "nothing is shown or checked once Discord is there");
    assert(["Moggcord 1.2.3, Discord 1.0.1", "downloading", "update failed (1)", "starting", "ready"].every(step => log.some(line => line.endsWith(step))), log.join("\n"));
});

test("a cache that can't be opened no longer stops the start", async t => {
    const { last, looked, session, tell, wait } = await start(t, { blocked: true });
    tell(launching);
    let shaders = "waiting", code = "waiting";
    session.clearStorageData({ storages: ["shadercache"] }).then(() => { shaders = "done"; });
    await wait(3);
    assert.equal(shaders, "waiting");
    await wait(1);
    assert.equal(shaders, "done");
    session.clearCodeCaches({}).then(() => { code = "done"; });
    await wait(4);
    assert.equal(code, "done");
    assert.equal(looked(), 2);
    assert.equal(last().hint, "");
});

test("only the clearing at the start gets a limit", async t => {
    const { main, session, ready, tell, wait } = await start(t, { blocked: true });
    tell(launching);
    let done = false;
    session.clearStorageData({ storages: ["cookies"] }).then(() => { done = true; });
    session.clearStorageData().then(() => { done = true; });
    main.webContents.emit("did-start-loading");
    session.clearCodeCaches({}).then(() => { done = true; });
    ready();
    session.clearStorageData({ storages: ["shadercache"] }).then(() => { done = true; });
    await wait(60);
    assert.equal(done, false);
    assert.deepEqual(session.cleared, ["cookies", "all", "code", "shadercache"]);

    session.blocked = false;
    assert.equal(await session.clearStorageData({ storages: ["shadercache"] }), "cleared");
});

test("asks to close a Discord that holds the folder instead of starting logged out", async t => {
    const { click, ended, last, relaunches, running, session, tell, wait, win } = await start(t, { others: [77, 78], blocked: true, visible: false, argv: ["Discord.exe", "--start-minimized", "--url"] });
    tell(launching);
    let cleared = false;
    session.clearStorageData({ storages: ["shadercache"] }).then(() => { cleared = true; });
    await wait(60);
    assert.equal(cleared, false);
    assert.deepEqual(last().buttons, [{ action: "closeOther", label: "Close it and restart" }]);
    assert(win.visible, "a start in the background becomes visible");

    running.delete(78);
    running.add(79);
    await click("closeOther");
    assert.deepEqual(ended, [77, 79], "only what is the other Discord at the moment of the click");
    assert.deepEqual(relaunches, [["--url"]]);
    await click("closeOther");
    assert.equal(relaunches.length, 1);
});

test("says so when the other Discord can't be closed", async t => {
    const { click, last, relaunches, tell, wait } = await start(t, { others: [77], closes: false });
    tell(checking);
    await wait(14);
    await click("closeOther");
    assert.equal(relaunches.length, 0);
    assert.match(last().hint, /Task Manager/);
    await click("restart");
    assert.equal(relaunches.length, 1);
});

test("restarts by itself as soon as the other Discord is gone", async t => {
    const { last, relaunches, running, wait } = await start(t, { others: [77], argv: ["Discord.exe", "--start-minimized"] });
    await wait(12);
    assert.equal(last().hint, "", "a start that is only slow isn't disturbed");
    await wait(2);
    assert.match(last().hint, /Another Discord/);
    running.clear();
    await wait(2);
    assert.deepEqual(relaunches, [undefined], "with the arguments of this start");
});

test("offers a way out when Discord's page loads but never gets ready", async t => {
    const { click, last, main, relaunches, safeMode, tell, wait } = await start(t);
    tell(launching);
    main.webContents.emit("did-start-loading");
    main.webContents.emit("did-fail-load", {}, -3, "ERR_ABORTED", "", true);
    main.webContents.emit("did-finish-load");
    await wait(view.QUIET_LIMITS.page / 1000 - 1);
    assert.equal(last().hint, "");
    await wait(2);
    assert.deepEqual(last().buttons.map(button => button.action), ["safeMode", "vanilla"]);
    await click("safeMode");
    assert.equal(safeMode.length, 1);
    assert.deepEqual(relaunches, [[]]);
});

test("names damaged files at once and starts without Moggcord on request", async t => {
    const { click, last, log, main, relaunches, tell } = await start(t);
    tell(launching);
    main.webContents.emit("preload-error", {}, "C:\\Discord\\other.js", new Error("not ours"));
    assert.equal(last().hint, "");
    main.webContents.emit("preload-error", {}, "C:\\moggcord\\preload.js", new SyntaxError("Unexpected end of input"));
    assert.match(last().hint, /Repair/);
    assert(log.some(line => line.includes("Unexpected end of input")));
    await click("vanilla");
    assert.deepEqual(relaunches, [["--vanilla"]]);
});

test("restarting saves the page's data first and waits for this Discord to end", () => {
    const order = [];
    const electron = { app: { relaunch: options => order.push(["relaunch", plain(options)]), exit: code => order.push(["exit", code]) }, session: { defaultSession: { flushStorageData: () => order.push("saved") } } };
    const { relaunchApp } = load(relaunchCode, { electron }, { process: { argv: ["Discord.exe", "--url"] } });
    relaunchApp();
    assert.deepEqual(order, ["saved", ["relaunch", { args: ["--url"] }], ["exit", 0]]);

    electron.session = { get defaultSession() { throw new Error("not ready"); } };
    order.length = 0;
    relaunchApp([]);
    assert.deepEqual(order, [["relaunch", { args: [] }], ["exit", 0]]);
});

test("Discord's own preload runs even when Moggcord's part breaks", () => {
    for (const broken of [true, false]) {
        const sent = [], loaded = [], exposed = [];
        const ipcRenderer = { send: (...args) => sent.push(args), on() { }, invoke: async () => "", sendSync: channel => { if (broken) throw new Error("no answer"); return channel.includes("Dir") ? "C:\\moggcord" : ""; } };
        const mocks = { "electron/renderer": { ipcRenderer, contextBridge: { exposeInMainWorld: name => exposed.push(name) }, webFrame: { executeJavaScript() { }, insertCSS() { } } }, "C:\\Discord\\preload.js": {} };
        const mock = name => { if (name === "C:\\Discord\\preload.js") loaded.push(name); return mocks[name] ?? require(name); };
        vm.runInNewContext(preloadCode, {
            module: { exports: {} }, exports: {}, require: mock, console: { error() { }, log() { }, warn() { } }, location: { protocol: "https:" }, setTimeout, clearTimeout,
            document: { readyState: "complete", addEventListener() { }, documentElement: {} }, window: { addEventListener() { } },
            process: { env: { DISCORD_PRELOAD: "C:\\Discord\\preload.js" }, platform: "win32", versions: {} }
        });
        assert.deepEqual(loaded, ["C:\\Discord\\preload.js"], `broken: ${broken}`);
        assert.equal(sent.some(([channel]) => channel === "MoggcordPreloadFailed"), broken);
    }
});

test("broken security rules in the settings never keep the page from loading", () => {
    for (const customCspRules of [undefined, null, { "a.example": 5, "b.example": null, "c.example": ["img-src"] }, new Proxy({}, { ownKeys() { throw new Error("unreadable"); } })]) {
        let listener;
        const { initCsp } = load(cspCode, {
            electron: { session: { defaultSession: { webRequest: { onHeadersReceived: callback => { listener = callback; }, onBeforeSendHeaders() { } } } } },
            "@main/settings": { NativeSettings: { store: { customCspRules } } }, "./manager": { registerCspIpcHandlers() { } }
        });
        initCsp();
        const answers = [];
        listener({ responseHeaders: { "content-security-policy": ["default-src 'self'; img-src 'self'"] }, resourceType: "mainFrame" }, answer => answers.push(answer));
        assert.equal(answers.length, 1);
    }
});

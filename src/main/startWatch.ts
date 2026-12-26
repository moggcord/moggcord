/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcEvents } from "@shared/IpcEvents";
import { describeStart, FIRST_VIEW, isSameView, LOOK_FOR_OTHER_AFTER, readSplashState, type StartAction, type StartClock, troubleOf } from "@shared/startView";
import { app, type BrowserWindow, ipcMain, type Session, session, type WebContents } from "electron";

import { requestSafeMode } from "./bootGuard";
import { crashLog } from "./crashLog";
import { endProcesses, findOtherDiscord, isRunning } from "./otherDiscord";
import { isLiveWindow } from "./safeWebContents";
import { installMoggcordSplashOverlay, renderSplash } from "./splashOverlay";
import { relaunchApp } from "./utils/relaunch";

/** Clearing a cache takes well under a second. Chromium never answers when it can't open that cache. */
const CACHE_LIMIT_MS = 4000;

const startedAt = Date.now();
const clock: Omit<StartClock, "unchanged"> = { view: FIRST_VIEW, failures: 0, page: "none", other: "none", damaged: false };

let changedAt = startedAt;
let finished = false;
let acting = false;
let splash: BrowserWindow | undefined;
let ticker: NodeJS.Timeout | undefined;
let blockers: number[] = [];
let looking: Promise<void> | undefined;
let lookedAt = 0;
let lastTrouble: string | null = null;
/** Kept, because Electron hands out a new object once nothing uses this one anymore, and that one would have no limit */
let limited: Session;

/** The log is what someone with a stuck start can send, so every step of the start is in it */
export function noteStart(message: string) {
    crashLog(`start +${((Date.now() - startedAt) / 1000).toFixed(1)}s ${message}`);
}

function render() {
    if (finished || acting || !splash || !isLiveWindow(splash)) return;

    const unchanged = Date.now() - changedAt;
    const trouble = troubleOf({ ...clock, unchanged });
    if (trouble !== lastTrouble) {
        if (trouble) noteStart(`trouble: ${trouble}`);
        lastTrouble = trouble;
    }

    const { view } = clock;
    const shown = view.step === "retrying" ? { ...view, seconds: Math.max(1, view.seconds - Math.floor(unchanged / 1000)) } : view;
    renderSplash(splash, describeStart(shown, trouble, app.getLocale()));

    // Discord hides this window when it starts minimized
    if (trouble && !splash.isVisible()) splash.showInactive();
}

function onSplashState(state: unknown) {
    const view = readSplashState(state);
    if (isSameView(view, clock.view)) return;

    if (view.step === "retrying") clock.failures++;
    if (view.step !== clock.view.step) noteStart(view.step === "retrying" ? `update failed (${clock.failures})` : view.step);
    clock.view = view;
    changedAt = Date.now();
    render();
}

function lookForOther() {
    lookedAt = Date.now();
    return looking ??= findOtherDiscord().then(found => {
        if (finished || !found.length) return;
        blockers = found;
        clock.other = "found";
        noteStart(`another Discord holds the folder: ${found.join(", ")}`);
        render();
    }).catch(err => noteStart(`could not look for another Discord: ${err}`)).finally(() => { looking = undefined; });
}

function tick() {
    if (blockers.length && !acting && !blockers.some(isRunning)) {
        // This start already failed to open the folder, a fresh one can
        noteStart("the other Discord is gone, restarting");
        return restart();
    }

    const quiet = Date.now() - changedAt;
    if (clock.view.step === "checking" && !blockers.length && quiet > LOOK_FOR_OTHER_AFTER && Date.now() - lookedAt > LOOK_FOR_OTHER_AFTER) lookForOther();
    render();
}

function stop() {
    clearInterval(ticker);
    ticker = undefined;
}

function finish() {
    finished = true;
    stop();
}

function restart(args?: string[]) {
    stop();
    acting = true;
    relaunchApp(args);
}

async function closeOther() {
    try {
        // Windows gives the number of an ended program to the next one, so an older list could name something else by now
        return await endProcesses(await findOtherDiscord());
    } catch (err) {
        noteStart(`could not close the other Discord: ${err}`);
        return false;
    }
}

async function act(action: StartAction) {
    if (acting) return;
    noteStart(`chosen: ${action}`);

    // Whoever clicked wants to see Discord afterwards
    const args = process.argv.slice(1).filter(arg => arg !== "--start-minimized");

    switch (action) {
        case "closeOther":
            acting = true;
            if (await closeOther()) return restart(args);
            acting = false;
            clock.other = "stuck";
            return render();
        case "safeMode":
            requestSafeMode();
            return restart(args);
        case "vanilla":
            return restart([...args, "--vanilla"]);
        default:
            return restart(args);
    }
}

/** Follows Discord's start window: what Discord tells it, and how long nothing happened */
export function watchSplashWindow(win: BrowserWindow) {
    if (splash === win || finished) return;
    splash = win;

    const { webContents } = win;
    const { send } = webContents;
    webContents.send = function (this: WebContents, channel: string, ...args: any[]) {
        if (channel === "DISCORD_SPLASH_UPDATE_STATE") onSplashState(args[0]);
        return send.call(this, channel, ...args);
    };

    ticker = setInterval(tick, 1000);
    win.once("closed", finish);
    webContents.once("dom-ready", () => {
        installMoggcordSplashOverlay(win, act);
        render();
    });
}

/** Follows the hidden main window until its page says that it is there */
export function watchMainWindow(win: BrowserWindow, preload: string) {
    if (finished) return;
    const { webContents } = win;

    webContents.on("did-start-loading", () => {
        if (finished || clock.page === "loading") return;
        if (clock.page === "none") noteStart("loading the page");
        clock.page = "loading";
    });
    webContents.on("did-finish-load", () => {
        if (finished || clock.page === "loaded") return;
        noteStart("page loaded");
        clock.page = "loaded";
        changedAt = Date.now();
    });
    webContents.on("did-fail-load", (_, code, description, __, isMainFrame) => {
        if (finished || !isMainFrame || code === -3) return;
        noteStart(`page failed to load: ${code} ${description}`);
        clock.page = "loading";
    });
    webContents.on("preload-error", (_, path, error) => {
        if (finished || path !== preload) return;
        noteStart(`preload failed: ${error?.stack ?? error}`);
        clock.damaged = true;
        render();
    });
}

async function withinLimit(name: string, clearing: Promise<unknown>) {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<boolean>(resolve => { timer = setTimeout(resolve, CACHE_LIMIT_MS, false); });
    const done = await Promise.race([clearing.then(() => true), limit]).finally(() => clearTimeout(timer));
    if (done) return;

    noteStart(`clearing the ${name} takes too long, no longer waiting for it`);
    await lookForOther();
    // Without the folder Discord looks logged out. The start window asks to close the other Discord, then this one restarts.
    if (clock.other !== "none") await new Promise(() => { });
}

/** Discord clears two caches before it loads its page and waits for it without a limit */
function limitCacheClearing() {
    limited = session.defaultSession;
    const { clearStorageData, clearCodeCaches } = limited;

    limited.clearStorageData = function (this: Session, options) {
        const clearing = clearStorageData.call(this, options);
        const onlyShaders = options?.storages?.length === 1 && String(options.storages[0]) === "shadercache";
        return finished || !onlyShaders ? clearing : withinLimit("shader cache", clearing);
    };
    limited.clearCodeCaches = function (this: Session, options) {
        const clearing = clearCodeCaches.call(this, options);
        return finished || clock.page !== "none" ? clearing : withinLimit("code cache", clearing);
    };
}

export function watchStart() {
    noteStart(`Moggcord ${VERSION}, Discord ${app.getVersion()}`);

    ipcMain.on(IpcEvents.PRELOAD_FAILED, (_, reason) => noteStart(`Moggcord could not start in a window: ${reason}`));
    ipcMain.once("DISCORD_APP_ASYNC_INDEX_TSX_LOADED", () => {
        noteStart("ready");
        finish();
    });

    app.whenReady().then(limitCacheClearing).catch(err => noteStart(`could not limit the cache clearing: ${err}`));
}

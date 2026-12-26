/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addSuspects, beginBoot, BootRecord, BootState, confirmBoot, isMainPage, isSignedOutPage, readBootRecord } from "@shared/bootGuard";
import { IpcEvents } from "@shared/IpcEvents";
import { ipcMain, type IpcMainEvent, type WebContents } from "electron";
import { join } from "path";

import { SETTINGS_DIR } from "./utils/constants";
import { readJsonDurably, writeFileDurably } from "./utils/durableFile";

const BOOT_FILE = join(SETTINGS_DIR, "boot.json");

let current: BootState | undefined;
let unconfirmed: WebContents | undefined;
const watched = new WeakSet<WebContents>();

function read() {
    try {
        return readBootRecord(readJsonDurably(BOOT_FILE));
    } catch {
        return readBootRecord(null);
    }
}

function write(record: BootRecord) {
    try {
        writeFileDurably(BOOT_FILE, JSON.stringify(record));
    } catch (err) {
        console.error("[Moggcord] Failed to write the start record", err);
    }
}

function beginBootFor(event: IpcMainEvent): BootState {
    const url = event.sender.getURL();
    if (current && !isMainPage(url)) return current;

    const [record, state] = beginBoot(read());
    const signedOut = isSignedOutPage(url);
    if (signedOut) record.pending--;
    unconfirmed = signedOut ? undefined : event.sender;
    watchForSignedOut(event.sender);
    setImmediate(() => write(record));
    return current = state;
}

function watchForSignedOut(page: WebContents) {
    if (watched.has(page)) return;
    watched.add(page);

    page.on("did-navigate-in-page", (_, url, isMainFrame) => {
        if (!isMainFrame || unconfirmed !== page || !isSignedOutPage(url)) return;
        unconfirmed = undefined;
        const record = read();
        if (record.pending) write({ ...record, pending: record.pending - 1 });
    });
}

ipcMain.on(IpcEvents.BOOT_BEGIN, event => { event.returnValue = beginBootFor(event); });

ipcMain.handle(IpcEvents.BOOT_CONFIRM, (_, enabledPlugins: unknown) => {
    unconfirmed = undefined;
    write(confirmBoot(read(), current?.safeMode || !Array.isArray(enabledPlugins) ? null : enabledPlugins));
});

ipcMain.handle(IpcEvents.BOOT_REPORT_CRASH, (_, plugins: unknown) => write(addSuspects(read(), plugins)));

export function requestSafeMode() {
    write({ ...read(), safeNext: true });
}

ipcMain.handle(IpcEvents.BOOT_REQUEST_SAFE_MODE, requestSafeMode);

export function forgetFailedStarts() {
    write({ ...read(), pending: 0 });
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { forgetFailedStarts } from "@main/bootGuard";
import { DATA_DIR } from "@main/utils/constants";
import { readJsonDurably, writeFileDurably } from "@main/utils/durableFile";
import { relaunchApp } from "@main/utils/relaunch";
import { isMainPage, isSignedOutPage } from "@shared/bootGuard";
import { app } from "electron";
import { copyFileSync, mkdirSync, rmSync } from "original-fs";
import { join } from "path";

import { buildFiles, verifyBuild } from "../../../scripts/lib/build-info.mjs";

const STATE_FILE = join(DATA_DIR, "update-state.json");
const REJECTED_FILE = join(DATA_DIR, "update-rejected.json");
const PREVIOUS_DIR = join(DATA_DIR, "previous-version");

const MAX_UNCONFIRMED_LOADS = 3;
const REJECTION_TTL = 24 * 60 * 60_000;

interface UpdateState {
    version: string;
    destinations: string[];
    loads: number;
}

interface Rejection {
    version: string;
    at: number;
    notified: boolean;
}

const plain = (version: string) => version.replace(/^v/, "");
const readState = () => readJsonDurably<UpdateState>(STATE_FILE);
const writeState = (state: UpdateState) => writeFileDurably(STATE_FILE, JSON.stringify(state));
const readRejection = () => readJsonDurably<Rejection>(REJECTED_FILE);

function copyBuild(from: string, to: string) {
    for (const name of [...buildFiles, "build-info.json"]) copyFileSync(join(from, name), join(to, name));
}

export function keepPreviousVersion(version: string, installDir: string, destinations: string[]) {
    try {
        verifyBuild(installDir);
        mkdirSync(PREVIOUS_DIR, { recursive: true });
        copyBuild(installDir, PREVIOUS_DIR);
        writeState({ version: plain(version), destinations, loads: 0 });
    } catch (err) {
        console.error("[Moggcord] Failed to keep the previous version", err);
    }
}

export function forgetUpdate() {
    rmSync(STATE_FILE, { force: true });
}

export function confirmUpdate(version: string) {
    if (readState()?.version === version) forgetUpdate();
}

export function isRejectedUpdate(version: string) {
    const rejection = readRejection();
    return rejection?.version === plain(version) && Date.now() - rejection.at < REJECTION_TTL;
}

export function takeRollbackNotice() {
    const rejection = readRejection();
    if (!rejection || rejection.notified) return null;

    writeFileDurably(REJECTED_FILE, JSON.stringify({ ...rejection, notified: true }));
    return rejection.version;
}

function restorePreviousVersion({ version, destinations }: UpdateState) {
    forgetUpdate();

    try {
        verifyBuild(PREVIOUS_DIR);
        for (const destination of destinations) copyBuild(PREVIOUS_DIR, destination);
    } catch (err) {
        console.error(`[Moggcord] Failed to go back from ${version}`, err);
        return false;
    }

    console.error(`[Moggcord] ${version} never started properly, went back to the previous version`);
    writeFileDurably(REJECTED_FILE, JSON.stringify({ version, at: Date.now(), notified: false }));
    forgetFailedStarts();
    return true;
}

export function recordUnconfirmedLoad() {
    const state = readState();
    if (!state) return false;

    if (++state.loads < MAX_UNCONFIRMED_LOADS) {
        writeState(state);
        return false;
    }

    return restorePreviousVersion(state);
}

export function forgiveUnconfirmedLoad() {
    const state = readState();
    if (!state?.loads) return;

    state.loads--;
    writeState(state);
}

export function initUpdateRollback() {
    const state = readState();
    if (state && state.version !== VERSION) forgetUpdate();

    app.on("browser-window-created", (_, win) => {
        let counted = false;
        let failed = false;

        win.webContents.on("did-fail-load", (_, code, __, ___, isMainFrame) => {
            if (isMainFrame && code !== -3) failed = true;
        });

        win.webContents.on("did-finish-load", () => {
            counted = false;
            if (failed) {
                failed = false;
                return;
            }

            const url = win.webContents.getURL();
            if (!/^https:\/\/(?:\w+\.)?discord\.com\//.test(url) || !isMainPage(url) || isSignedOutPage(url)) return;

            counted = true;
            if (recordUnconfirmedLoad()) relaunchApp();
        });

        win.webContents.on("did-navigate-in-page", (_, url) => {
            if (!counted || !isSignedOutPage(url)) return;
            counted = false;
            forgiveUnconfirmedLoad();
        });
    });
}

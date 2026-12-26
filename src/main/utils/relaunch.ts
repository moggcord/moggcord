/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { app, session } from "electron";

/** Starts Discord again once this one is gone. Two at a time block each other, because both need the same folder. */
export function relaunchApp(args = process.argv.slice(1)) {
    try {
        session.defaultSession.flushStorageData();
    } catch (err) {
        console.error("[Moggcord] Failed to save the page's data before restarting", err);
    }

    app.relaunch({ args });
    app.exit(0);
}

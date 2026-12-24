/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { spawn } from "child_process";
import { app } from "electron";

export function relaunchApp() {
    if (process.platform === "win32") {
        spawn(process.execPath, process.argv.slice(1), {
            detached: true,
            stdio: "ignore"
        }).unref();
    } else {
        app.relaunch();
    }
    app.exit(0);
}

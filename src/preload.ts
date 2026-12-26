/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { IpcEvents } from "@shared/IpcEvents";
import { ipcRenderer } from "electron/renderer";

try {
    require("./preloadPage");
} catch (err: any) {
    console.error("[Moggcord] Failed to start in this window", err);
    ipcRenderer.send(IpcEvents.PRELOAD_FAILED, String(err?.stack ?? err));
}

// Has to run whatever happens above: without it Discord's page never reports that it is there, and the start window
// stays open forever. Not supported in sandboxed preload scripts but Discord doesn't support it either so who cares
if (IS_DISCORD_DESKTOP && location.protocol !== "data:") require(process.env.DISCORD_PRELOAD!);

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcMainInvokeEvent } from "electron";
import { existsSync, type PathLike, writeFileSync } from "fs";
import { join } from "path";

import type { Theme } from "./types";
import { apiUrl, validThemeContent } from "./utils/catalog";

const themeFilename = (theme: Theme) => `${theme.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "_")}.theme.css`;

export async function themeExists(_: IpcMainInvokeEvent, dir: PathLike, theme: Theme) {
    return existsSync(join(dir.toString(), themeFilename(theme)));
}

export function getThemesDir(_: IpcMainInvokeEvent, dir: PathLike, theme: Theme) {
    return join(dir.toString(), themeFilename(theme));
}

export async function downloadTheme(_: IpcMainInvokeEvent, dir: PathLike, theme: Theme) {
    if (!theme.content || !theme.name) return;
    const path = join(dir.toString(), themeFilename(theme));
    if (theme.snapshot) {
        if (!validThemeContent(theme.content)) throw new Error("The saved theme content is invalid.");
        writeFileSync(path, Buffer.from(theme.content, "base64"));
        return;
    }
    const download = await fetch(`${apiUrl}/download/${theme.id}`, { signal: AbortSignal.timeout(15000) });
    if (!download.ok) throw new Error(`Theme server answered with ${download.status}`);
    const content = await download.text();
    writeFileSync(path, content);
}

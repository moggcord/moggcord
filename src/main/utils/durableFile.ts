/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";

const backupOf = (path: string) => `${path}.bak`;

export function writeFileDurably(path: string, contents: string) {
    const temp = `${path}.${process.pid}.tmp`;

    try {
        const fd = openSync(temp, "w");
        try {
            writeFileSync(fd, contents);
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }

        if (existsSync(path)) copyFileSync(path, backupOf(path));
        renameSync(temp, path);
    } catch {
        rmSync(temp, { force: true });
        writeFileSync(path, contents);
    }
}

export function readJsonDurably<T>(path: string): T | null {
    let text: string;
    try {
        text = readFileSync(path, "utf-8");
    } catch (err: any) {
        if (err?.code === "ENOENT") return null;
        throw err;
    }

    try {
        return JSON.parse(text);
    } catch (err) {
        console.error(`[Moggcord] ${path} is damaged, trying its backup`, err);
    }

    try {
        copyFileSync(path, `${path}.damaged`);
        return JSON.parse(readFileSync(backupOf(path), "utf-8"));
    } catch {
        return null;
    }
}

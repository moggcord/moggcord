/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFile } from "child_process";
import { app } from "electron";
import { win32 } from "path";

const { basename, dirname, normalize } = win32;

export interface RunningProcess {
    pid: number;
    parent: number;
    path: string;
    command: string;
}

interface OwnProcess {
    pid: number;
    path: string;
    userData: string;
}

const samePath = (a: string, b: string) => normalize(a).replace(/\\+$/, "").toLowerCase() === normalize(b).replace(/\\+$/, "").toLowerCase();
const typeOf = ({ command }: RunningProcess) => /--type=([\w-]+)/.exec(command)?.[1] ?? null;

function folderOf({ command }: RunningProcess) {
    const match = /--user-data-dir=(?:"([^"]+)"|(\S+))|"--user-data-dir=([^"]+)"/.exec(command);
    return match ? match[1] ?? match[2] ?? match[3] : null;
}

/**
 * Discord only runs once per folder. A Discord that didn't end properly gives up that place but still holds the
 * folder, and the next start waits for it forever. Finds exactly those: same channel, same folder, not this one.
 */
export function findBlockers(running: RunningProcess[], own: OwnProcess): number[] {
    const channel = dirname(dirname(own.path));
    const inDefaultFolder = basename(own.userData).toLowerCase() === basename(own.path).toLowerCase().replace(/\.exe$/, "");
    const discords = running.filter(({ path }) =>
        basename(path).toLowerCase() === basename(own.path).toLowerCase() && samePath(dirname(dirname(path)), channel));
    const byPid = new Map(discords.map(discord => [discord.pid, discord]));

    const mainOf = (discord: RunningProcess) => {
        const seen = new Set<number>();
        while (!seen.has(discord.pid)) {
            seen.add(discord.pid);
            const parent = byPid.get(discord.parent);
            if (!parent || discord.pid === own.pid) break;
            discord = parent;
        }
        return discord;
    };

    const families = new Map<number, RunningProcess[]>();
    for (const discord of discords) {
        const { pid } = mainOf(discord);
        families.set(pid, [...families.get(pid) ?? [], discord]);
    }
    families.delete(own.pid);

    return [...families].flatMap(([pid, family]) => {
        const main = byPid.get(pid)!;
        const type = typeOf(main);
        // Reports a crash after its Discord is gone and ends by itself
        if (type === "crashpad-handler" || type === "relauncher") return [];

        const folder = family.map(folderOf).find(Boolean);
        if (folder ? !samePath(folder, own.userData) : type !== null || !inDefaultFolder) return [];
        return family.map(discord => discord.pid);
    });
}

function listDiscords(): Promise<RunningProcess[]> {
    const script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; "
        + "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter \"Name = '$env:MOGGCORD_DISCORD_NAME'\" | "
        + "Where-Object ExecutablePath | ForEach-Object { @{ pid = $_.ProcessId; parent = $_.ParentProcessId; path = $_.ExecutablePath; command = [string]$_.CommandLine } })";

    return new Promise((resolve, reject) => {
        execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
            windowsHide: true,
            timeout: 15_000,
            maxBuffer: 4 * 1024 * 1024,
            env: { ...process.env, MOGGCORD_DISCORD_NAME: basename(process.execPath).replaceAll("'", "''") }
        }, (err, stdout) => {
            if (err) return reject(err);
            try {
                resolve(JSON.parse(stdout || "[]"));
            } catch (parseError) {
                reject(parseError);
            }
        });
    });
}

export async function findOtherDiscord(): Promise<number[]> {
    if (process.platform !== "win32") return [];
    return findBlockers(await listDiscords(), { pid: process.pid, path: process.execPath, userData: app.getPath("userData") });
}

export function isRunning(pid: number) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err: any) {
        return err?.code === "EPERM";
    }
}

/** Ends these programs and tells whether they are really gone */
export async function endProcesses(pids: number[], waitMs = 6000): Promise<boolean> {
    for (const pid of pids) {
        try {
            process.kill(pid);
        } catch { /* already gone, or it runs as administrator */ }
    }

    for (const until = Date.now() + waitMs; Date.now() < until;) {
        if (!pids.some(isRunning)) return true;
        await new Promise(resolve => setTimeout(resolve, 150));
    }
    return !pids.some(isRunning);
}

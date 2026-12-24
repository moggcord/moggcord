/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const FAILED_STARTS_BEFORE_SAFE_MODE = 3;
const MAX_SUSPECTS = 8;
const MAX_PLUGINS = 1000;

export interface BootRecord {
    pending: number;
    safeNext: boolean;
    lastGood: string[];
    suspects: string[];
}

export interface BootState {
    safeMode: boolean;
    reason: "crashes" | "manual" | null;
    failedStarts: number;
    suspects: string[];
    lastGood: string[];
}

export const NORMAL_BOOT: BootState = { safeMode: false, reason: null, failedStarts: 0, suspects: [], lastGood: [] };

function pathOf(url: string) {
    try {
        return new URL(url).pathname;
    } catch {
        return null;
    }
}

export function isMainPage(url: string) {
    const path = pathOf(url);
    return path !== null && !/^\/(?:popout|overlay)/.test(path);
}

export const SIGNED_OUT_PAGE = /^\/(?:login|register|reset|verify|authorize|oauth2|invite)/;

export function isSignedOutPage(url: string) {
    const path = pathOf(url);
    return path !== null && SIGNED_OUT_PAGE.test(path);
}

const names = (value: unknown, limit = MAX_PLUGINS) => Array.isArray(value)
    ? [...new Set(value.filter((name): name is string => typeof name === "string" && name.length < 100))].slice(0, limit)
    : [];

export function readBootRecord(raw: unknown): BootRecord {
    const record = raw !== null && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const pending = Number(record.pending);

    return {
        pending: Number.isSafeInteger(pending) && pending > 0 ? pending : 0,
        safeNext: record.safeNext === true,
        lastGood: names(record.lastGood),
        suspects: names(record.suspects, MAX_SUSPECTS)
    };
}

export function beginBoot(record: BootRecord): [BootRecord, BootState] {
    const failedStarts = record.pending;
    const reason = record.safeNext ? "manual" : failedStarts >= FAILED_STARTS_BEFORE_SAFE_MODE ? "crashes" : null;

    return [
        { ...record, pending: record.pending + 1, safeNext: false },
        { safeMode: reason !== null, reason, failedStarts, suspects: record.suspects, lastGood: record.lastGood }
    ];
}

export function confirmBoot(record: BootRecord, enabledPlugins: string[] | null): BootRecord {
    return enabledPlugins
        ? { pending: 0, safeNext: false, lastGood: names(enabledPlugins), suspects: [] }
        : { ...record, pending: 0 };
}

export function addSuspects(record: BootRecord, plugins: unknown): BootRecord {
    return { ...record, suspects: names([...names(plugins), ...record.suspects], MAX_SUSPECTS) };
}

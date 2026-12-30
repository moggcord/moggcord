/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { MAX_REQUEST_BYTES } from "./core";

const allowed = new Set(["device/start", "device/poll", "account", "operations", "shared-operations", "batch-operations", "invite", "join", "members", "member", "leave", "logout"]);

export async function request(_: unknown, endpoint: string, token: string, body?: string): Promise<{ status: number; body: string; }> {
    if (!allowed.has(endpoint) || (token && !/^[\w-]{43}$/.test(token)) || (body !== undefined && new TextEncoder().encode(body).byteLength > MAX_REQUEST_BYTES)) throw new Error("Ungültige ClientTags-Anfrage.");
    const response = await fetch(`https://moggcord.cc/api/plugins/clienttags/${endpoint}`, {
        method: body === undefined ? "GET" : "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(10_000),
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body
    });
    const text = await response.text();
    if (text.length > 16_000_000) throw new Error("Die ClientTags-Antwort ist zu groß.");
    return { status: response.status, body: text };
}

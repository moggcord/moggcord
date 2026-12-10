/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-laterAAAAA
 */

import { isIP } from "node:net";

import type { IpcMainInvokeEvent } from "electron";

export interface ApiOpenParams {
    host: string;
    port: number;
    apiKey: string;
    tab: string;
    variables: Record<string, string>;
    user?: string;
    channelId?: string;
    channelName?: string;
    guildName?: string;
}

export interface LiveSyncParams {
    host: string;
    port: number;
    apiKey: string;
    active: boolean;
    user?: string;
    channelId?: string;
    channelName?: string;
    guildName?: string;
    apfel?: string;
    birne?: string;
}

export interface ApiOpenResult {
    ok: boolean;
    status?: number;
    data?: unknown;
    error?: "invalid" | "network" | "timeout" | "cancelled";
}

const TIMEOUT_MS = 30000;
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const requests = new Map<number, { id: string; controller: AbortController; }>();

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHttpUrl(value: string): boolean {
    try {
        const parsed = new URL(value);
        return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
    } catch {
        return false;
    }
}

async function readJsonBody(response: Response, controller: AbortController): Promise<unknown> {
    if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES || !response.body) {
        controller.abort();
        throw new Error("Response too large");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > MAX_RESPONSE_BYTES) {
            controller.abort();
            throw new Error("Response too large");
        }
        chunks.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export interface CooldownCheckParams {
    host: string;
    port: number;
    apiKey: string;
    tab: string;
}

export async function getCooldown(_event: IpcMainInvokeEvent, params: CooldownCheckParams): Promise<ApiOpenResult> {
    const value: unknown = params;
    if (!isRecord(value) || typeof value.host !== "string" || typeof value.port !== "number"
        || typeof value.apiKey !== "string" || typeof value.tab !== "string")
        return { ok: false, error: "invalid" };

    const host = value.host.trim();
    const apiKey = value.apiKey.trim();
    const tab = value.tab.trim();
    const { port } = value;
    if (!host || host.length > 253 || /[\s\\/?#@]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535
        || !apiKey || apiKey.length > 8192 || /[\r\n]/.test(apiKey) || !tab || tab.length > 256)
        return { ok: false, error: "invalid" };

    let url: URL;
    try {
        const urlHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
        url = new URL(`http://${urlHost}:${port}/v1/cooldown?tab=${encodeURIComponent(tab)}`);
    } catch {
        return { ok: false, error: "invalid" };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let responseStatus: number | undefined;
    try {
        const response = await fetch(url.href, {
            method: "GET",
            headers: {
                Accept: "application/json",
                Authorization: `Bearer ${apiKey}`
            },
            signal: controller.signal,
            credentials: "omit",
            redirect: "error",
            referrerPolicy: "no-referrer",
            cache: "no-store"
        });
        responseStatus = response.status;
        if (!response.ok) {
            controller.abort();
            return { ok: false, status: response.status };
        }
        const data = await readJsonBody(response, controller);
        return { ok: true, status: response.status, data };
    } catch {
        return { ok: false, ...(responseStatus != null ? { status: responseStatus } : {}), error: "network" };
    } finally {
        clearTimeout(timeout);
    }
}

export async function openLink(event: IpcMainInvokeEvent, requestId: string, params: ApiOpenParams): Promise<ApiOpenResult> {
    const value: unknown = params;
    if (typeof requestId !== "string" || !/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)
        || !isRecord(value) || typeof value.host !== "string" || typeof value.port !== "number"
        || typeof value.apiKey !== "string" || typeof value.tab !== "string" || !isRecord(value.variables))
        return { ok: false, error: "invalid" };

    const host = value.host.trim();
    const apiKey = value.apiKey.trim();
    const tab = value.tab.trim();
    const isTab2 = tab.toLowerCase() === "tab2";
    const { port, variables } = value;
    const apfel = variables.apfel;
    const birne = variables.birne;
    const validApfel = typeof apfel === "string" && (isTab2 ? isHttpUrl(apfel) : isIP(apfel) !== 0);
    const validBirne = typeof birne === "string" && ((/^[1-9]\d{0,4}$/.test(birne) && Number(birne) <= 65535) || (isTab2 && birne === ""));
    if (!host || host.length > 253 || /[\s\\/?#@]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535
        || !apiKey || apiKey.length > 8192 || /[\r\n]/.test(apiKey) || !tab || tab.length > 256
        || Object.keys(variables).length > 128 || Object.values(variables).some(item => typeof item !== "string")
        || !validApfel || !validBirne)
        return { ok: false, error: "invalid" };

    let url: URL;
    let body: string;
    try {
        const urlHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
        url = new URL(`http://${urlHost}:${port}/v1/open`);
        const payload: Record<string, unknown> = { tab, variables, save: false, saveVariables: false };
        if (typeof value.user === "string" && value.user.trim()) payload.user = value.user.trim().slice(0, 60);
        if (typeof value.channelId === "string" && value.channelId.trim()) payload.channelId = value.channelId.trim().slice(0, 40);
        if (typeof value.channelName === "string" && value.channelName.trim()) payload.channelName = value.channelName.trim().slice(0, 80);
        if (typeof value.guildName === "string" && value.guildName.trim()) payload.guildName = value.guildName.trim().slice(0, 80);
        body = JSON.stringify(payload);
        if (Buffer.byteLength(body, "utf8") > MAX_REQUEST_BYTES) return { ok: false, error: "invalid" };
    } catch {
        return { ok: false, error: "invalid" };
    }

    const senderId = event.sender.id;
    if (requests.has(senderId)) return { ok: false, error: "invalid" };
    const controller = new AbortController();
    const request = { id: requestId, controller };
    requests.set(senderId, request);
    let timedOut = false;
    let responseStatus: number | undefined;
    const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, TIMEOUT_MS);

    try {
        const response = await fetch(url.href, {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`
            },
            body,
            signal: controller.signal,
            credentials: "omit",
            redirect: "error",
            referrerPolicy: "no-referrer",
            cache: "no-store"
        });
        responseStatus = response.status;
        if (!response.ok) {
            let errorData: unknown;
            if (response.status === 429) {
                try { errorData = await readJsonBody(response, controller); } catch { /* ignore */ }
            }
            controller.abort();
            return { ok: false, status: response.status, ...(errorData !== undefined ? { data: errorData } : {}) };
        }
        const data = await readJsonBody(response, controller);
        return { ok: true, status: response.status, data };
    } catch {
        return { ok: false, ...(responseStatus != null ? { status: responseStatus } : {}), error: timedOut ? "timeout" : controller.signal.aborted ? "cancelled" : "network" };
    } finally {
        clearTimeout(timeout);
        if (requests.get(senderId) === request) requests.delete(senderId);
    }
}

export function cancelOpen(event: IpcMainInvokeEvent, requestId: string) {
    const request = requests.get(event.sender.id);
    if (request?.id === requestId) {
        request.controller.abort();
        requests.delete(event.sender.id);
    }
}

export async function sendLive(_event: IpcMainInvokeEvent, params: LiveSyncParams): Promise<ApiOpenResult> {
    const value: unknown = params;
    if (!isRecord(value) || typeof value.host !== "string" || typeof value.port !== "number"
        || typeof value.apiKey !== "string" || typeof value.active !== "boolean")
        return { ok: false, error: "invalid" };

    const host = value.host.trim();
    const apiKey = value.apiKey.trim();
    const { port, active } = value;
    if (!host || host.length > 253 || /[\s\\/?#@]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535
        || !apiKey || apiKey.length > 8192 || /[\r\n]/.test(apiKey))
        return { ok: false, error: "invalid" };

    const payload: Record<string, unknown> = { active };
    if (typeof value.user === "string" && value.user.trim()) payload.user = value.user.trim().slice(0, 60);

    if (active) {
        if (typeof value.apfel !== "string" || isIP(value.apfel) === 0
            || typeof value.birne !== "string" || !/^[1-9]\d{0,4}$/.test(value.birne) || Number(value.birne) > 65535)
            return { ok: false, error: "invalid" };
        payload.apfel = value.apfel;
        payload.birne = value.birne;
        if (typeof value.channelId === "string" && value.channelId.trim()) payload.channelId = value.channelId.trim().slice(0, 40);
        if (typeof value.channelName === "string" && value.channelName.trim()) payload.channelName = value.channelName.trim().slice(0, 80);
        if (typeof value.guildName === "string" && value.guildName.trim()) payload.guildName = value.guildName.trim().slice(0, 80);
    }

    let url: URL;
    let body: string;
    try {
        const urlHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
        url = new URL(`http://${urlHost}:${port}/v1/live`);
        body = JSON.stringify(payload);
        if (Buffer.byteLength(body, "utf8") > MAX_REQUEST_BYTES) return { ok: false, error: "invalid" };
    } catch {
        return { ok: false, error: "invalid" };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let responseStatus: number | undefined;
    try {
        const response = await fetch(url.href, {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`
            },
            body,
            signal: controller.signal,
            credentials: "omit",
            redirect: "error",
            referrerPolicy: "no-referrer",
            cache: "no-store"
        });
        responseStatus = response.status;
        if (!response.ok) {
            controller.abort();
            return { ok: false, status: response.status };
        }
        const data = await readJsonBody(response, controller);
        return { ok: true, status: response.status, data };
    } catch {
        return { ok: false, ...(responseStatus != null ? { status: responseStatus } : {}), error: "network" };
    } finally {
        clearTimeout(timeout);
    }
}

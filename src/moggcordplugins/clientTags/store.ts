/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import type { PluginNative } from "@utils/types";

import { applyOperation, AUTO_TAG, DEFAULT_COLOR, MAX_BATCH_OPERATIONS, MAX_BULK_USERS, MAX_REQUEST_BYTES, type Operation, overlay, type Tags, validOperation } from "./core";

interface Snapshot { id: string; name: string; ownerId: string; ownerName?: string; tags: Tags; canEdit?: boolean; }
export interface Member { id: string; username: string; status: "active" | "removed" | "banned"; role?: "viewer" | "editor"; joinedAt: number; }
interface Account { user: { id: string; username: string; }; own: Snapshot; subscriptions: Snapshot[]; }
interface Pairing { deviceCode: string; userCode: string; verificationUrl: string; expiresAt: number; }
interface PendingOperation extends Operation { listId?: string; }
interface State { tags: Tags; pending: PendingOperation[]; token: string; user?: Account["user"]; subscriptions: Snapshot[]; pairing?: Pairing; invite?: string; }
const KEY = "MoggcordClientTags.v1";
const Native = (typeof VencordNative === "undefined" ? undefined : VencordNative.pluginHelpers?.ClientTags) as PluginNative<typeof import("./native")> | undefined;
export let state: State = { tags: {}, pending: [], token: "", subscriptions: [] };
export let status = "Tags werden lokal gespeichert.";
const listeners = new Set<() => void>();
let ready: Promise<void> | undefined;
let writes = Promise.resolve();
let syncing: Promise<void> | undefined;
let generation = 0;

export function subscribe(callback: () => void) { listeners.add(callback); return () => { listeners.delete(callback); }; }
function notify() { for (const callback of listeners) callback(); }
export function initialize() {
    return ready ??= (async () => {
        const saved = await DataStore.get<State>(KEY);
        if (saved) state = saved;
        else {
            const legacy = await DataStore.get<{ tags?: Tags; }>("SharedUserTags.v1");
            if (legacy?.tags) state.tags = structuredClone(legacy.tags);
            await DataStore.set(KEY, state);
        }
        notify();
    })();
}
function change(update: () => void) {
    const result = writes.then(async () => { update(); await DataStore.set(KEY, structuredClone(state)); notify(); });
    writes = result.catch(error => { status = error instanceof Error ? error.message : "Lokales Speichern fehlgeschlagen."; notify(); });
    return result;
}
const errors: Record<string, string> = {
    client_tags_sign_in_required: "Bitte dein Moggcord-Konto erneut verbinden.",
    client_tags_member_banned: "Der Besitzer hat dein Moggcord-Konto für diese Liste gesperrt.",
    client_tags_invite_invalid: "Der Einladungscode ist ungültig oder wurde ersetzt.",
    client_tags_own_list: "Deine eigene Liste ist bereits eingebunden.",
    client_tags_code_expired: "Der Verbindungscode ist abgelaufen. Bitte einen neuen anfordern.",
    client_tags_use_unban: "Zum Aufheben einer Sperre bitte Entbannen verwenden.",
    client_tags_member_inactive: "Dieses Mitglied ist nicht mehr mit deiner Liste verbunden.",
    client_tags_write_denied: "Die Schreibrechte für diese gemeinsame Liste fehlen oder wurden entzogen.",
    client_tags_list_full: "Die Liste ist voll. Bitte zuerst vorhandene Tags entfernen.",
    rate_limited: "Zu viele Anfragen. Bitte später erneut versuchen."
};
export async function api<T>(endpoint: string, body?: object, token = state.token): Promise<T> {
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    let response: { status: number; body: string; };
    if (Native) response = await Native.request(endpoint, token, serialized);
    else {
        const result = await fetch(`https://moggcord.cc/api/plugins/clienttags/${endpoint}`, {
            method: serialized === undefined ? "GET" : "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(10_000),
            headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: serialized
        });
        response = { status: result.status, body: await result.text() };
    }
    const data = JSON.parse(response.body);
    if (response.status < 200 || response.status >= 300) {
        const code = data.error?.code ?? "request_failed";
        throw Object.assign(new Error(errors[code] ?? `ClientTags-Anfrage fehlgeschlagen (HTTP ${response.status}).`), { status: response.status, code });
    }
    return data;
}
export function report(error: unknown) { status = error instanceof Error ? error.message : "ClientTags-Aktion fehlgeschlagen."; notify(); }
export async function editTag(userId: string, label: string, color = DEFAULT_COLOR, kind: Operation["kind"] = "add", listId?: string) {
    return editTags([userId], label, color, kind, listId);
}
export async function editTags(userIds: string[], label: string, color = DEFAULT_COLOR, kind: Operation["kind"] = "add", listId?: string): Promise<number> {
    if (!Array.isArray(userIds) || !userIds.length) throw new Error("Bitte mindestens eine User-ID eingeben.");
    const uniqueIds = [...new Set(userIds)];
    if (uniqueIds.length > MAX_BULK_USERS) throw new Error(`Höchstens ${MAX_BULK_USERS} verschiedene User-IDs pro Sammelaktion sind erlaubt.`);
    if (listId !== undefined && (typeof listId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(listId))) throw new Error("Ungültige gemeinsame Liste.");
    const operations: PendingOperation[] = uniqueIds.map(userId => ({ id: crypto.randomUUID(), userId, label: typeof label === "string" ? label.trim() : label, color, kind, ...(listId !== undefined ? { listId } : {}) }));
    if (operations.some(op => !validOperation(op))) throw new Error("Ungültiger Tag oder ungültige User-ID.");
    await initialize();
    let changed = 0;
    await change(() => {
        const shared = listId !== undefined ? state.subscriptions.find(list => list.id === listId) : undefined;
        if (listId !== undefined && (!state.token || !shared?.canEdit)) throw new Error(errors.client_tags_write_denied);
        const target = shared?.tags ?? state.tags;
        for (const op of operations) {
            if (kind === "add" ? target[op.userId]?.[op.label] === color : !Object.hasOwn(target[op.userId] ?? {}, op.label)) continue;
            applyOperation(target, op);
            if (state.token) state.pending.push(op);
            changed++;
        }
    });
    if (!changed) return 0;
    status = state.token ? "Änderung vorgemerkt. Synchronisierung läuft …" : "Tags werden lokal gespeichert.";
    notify();
    void sync();
    return changed;
}
export async function markContact(userId: string) {
    await initialize();
    if (!state.tags[userId]?.[AUTO_TAG]) await editTag(userId, AUTO_TAG);
}
export async function startPairing() {
    await initialize();
    const result = await api<Omit<Pairing, "expiresAt"> & { expiresIn: number; }>("device/start", {}, "");
    await change(() => { state.pairing = { ...result, expiresAt: Date.now() + result.expiresIn * 1000 }; });
}
export async function createInvite() {
    const result = await api<{ code: string; }>("invite", {});
    await change(() => { state.invite = result.code; });
}
export async function joinList(code: string) { await api("join", { code: code.trim() }); await sync(); }
export async function leaveList(listId: string) {
    await api("leave", { listId });
    await change(() => { state.subscriptions = state.subscriptions.filter(list => list.id !== listId); });
    await sync();
}
export async function members() { return (await api<{ members: Member[]; }>("members")).members; }
export async function changeMember(userId: string, action: "remove" | "ban" | "unban" | "editor" | "viewer") { await api("member", { userId, action }); }
export async function disconnect() {
    await initialize();
    if (state.pending.length) throw new Error("Zuerst ausstehende Änderungen synchronisieren, damit sie nicht verloren gehen.");
    if (state.token) {
        try { await api("logout", {}); }
        catch (error) { if ((error as { status?: number; }).status !== 401) throw error; }
    }
    generation++;
    await change(() => { state.token = ""; state.user = undefined; state.subscriptions = []; state.pairing = undefined; state.invite = undefined; });
    status = "Verbindung getrennt. Eigene Tags bleiben lokal erhalten."; notify();
}
export function sync(): Promise<void> { return syncing ??= runSync().catch(report).finally(() => { syncing = undefined; }); }
async function runSync() {
    await initialize(); await writes;
    const currentGeneration = generation;
    if (state.pairing) {
        if (state.pairing.expiresAt < Date.now()) {
            await change(() => { state.pairing = undefined; });
            status = "Verbindungscode abgelaufen. Bitte einen neuen anfordern."; notify(); return;
        }
        const result = await api<{ pending?: boolean; token?: string; }>("device/poll", undefined, state.pairing.deviceCode);
        if (result.token) {
            const account = await api<Account>("account", undefined, result.token);
            if (state.user && state.user.id !== account.user.id) {
                await api("logout", {}, result.token);
                await change(() => { state.pairing = undefined; });
                throw new Error("Bitte dieselbe Moggcord-Anmeldung wie zuvor verwenden oder die bestehende Kontoverbindung zuerst trennen.");
            }
            await change(() => {
                const initial = !state.token;
                state.token = result.token!; state.user = account.user; state.pairing = undefined;
                if (initial) for (const [userId, tags] of Object.entries(state.tags)) for (const [label, color] of Object.entries(tags))
                    state.pending.push({ id: crypto.randomUUID(), userId, label, color, kind: "add" });
            });
        }
    }
    if (!state.token) { status = state.pairing ? "Bitte die Verbindung auf moggcord.cc bestätigen." : "Tags werden lokal gespeichert."; notify(); return; }
    try {
        let rejected = false;
        while (state.pending.length && currentGeneration === generation) {
            const { listId } = state.pending[0];
            const batch: PendingOperation[] = [];
            const body: { operations: Operation[]; listId?: string; } = { operations: [], ...(listId !== undefined ? { listId } : {}) };
            for (const op of state.pending) {
                if (op.listId !== listId || batch.length === MAX_BATCH_OPERATIONS) break;
                body.operations.push({ id: op.id, userId: op.userId, label: op.label, color: op.color, kind: op.kind });
                if (new TextEncoder().encode(JSON.stringify(body)).byteLength > MAX_REQUEST_BYTES) {
                    body.operations.pop();
                    break;
                }
                batch.push(op);
            }
            if (!batch.length) throw new Error("Eine ausstehende ClientTags-Änderung ist zu groß.");
            let denied = false;
            try { await api(batch.length > 1 ? "batch-operations" : listId !== undefined ? "shared-operations" : "operations", batch.length > 1 ? body : batch[0]); }
            catch (error) {
                if (listId === undefined || (error as { code?: string; }).code !== "client_tags_write_denied") throw error;
                rejected = denied = true;
            }
            const acknowledged = new Set(batch.map(op => op.id));
            await change(() => { state.pending = state.pending.filter(op => denied ? op.listId !== listId : !acknowledged.has(op.id)); });
        }
        const account = await api<Account>("account");
        if (currentGeneration !== generation) return;
        await change(() => {
            state.pending = state.pending.filter(op => {
                const allowed = !op.listId || account.subscriptions.some(list => list.id === op.listId && list.canEdit);
                if (!allowed) rejected = true;
                return allowed;
            });
            state.user = account.user;
            state.tags = overlay(account.own.tags, state.pending.filter(op => !op.listId));
            state.subscriptions = account.subscriptions.map(list => ({ ...list, tags: overlay(list.tags, state.pending.filter(op => op.listId === list.id)) }));
        });
        status = rejected ? "Eine Änderung an einer gemeinsamen Liste wurde wegen fehlender Schreibrechte nicht übernommen. Die übrigen Änderungen sind synchronisiert."
            : `Synchronisiert um ${new Date().toLocaleTimeString()}.`;
        notify();
    } catch (error) {
        await change(() => { state.subscriptions = []; });
        throw error;
    }
}

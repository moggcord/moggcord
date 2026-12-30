/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const AUTO_TAG = "bereits angeschrieben";
export const DEFAULT_COLOR = "#5865f2";
export type Tags = Record<string, Record<string, string>>;
export interface Operation { id: string; userId: string; label: string; color: string; kind: "add" | "remove"; }
export interface Snapshot { name: string; tags: Tags; canWrite?: boolean; }
export interface SharedList { url: string; secret: string; snapshot?: Snapshot; }
export interface State { tags: Tags; pending: Operation[]; shares: SharedList[]; ownerUrl: string; ownerSecret: string; }

export function validLabel(label: unknown): label is string {
    return typeof label === "string" && label.trim() === label && label.length > 0 && label.length <= 40
        && !/[\u0000-\u001f\u007f]/.test(label) && !["__proto__", "constructor", "prototype"].includes(label);
}

export function validOperation(op: Operation): boolean {
    return !!op && typeof op.id === "string" && /^[a-zA-Z0-9-]{16,80}$/.test(op.id)
        && typeof op.userId === "string" && /^\d{1,20}$/.test(op.userId) && validLabel(op.label)
        && typeof op.color === "string" && /^#[a-fA-F0-9]{6}$/.test(op.color)
        && (op.kind === "add" || op.kind === "remove");
}

export function applyOperation(tags: Tags, op: Operation) {
    if (!validOperation(op)) throw new Error("Ungültiger Tag oder ungültige User-ID.");
    if (op.kind === "add") {
        tags[op.userId] ??= {};
        tags[op.userId][op.label] = op.color;
    } else if (tags[op.userId]) {
        delete tags[op.userId][op.label];
        if (!Object.keys(tags[op.userId]).length) delete tags[op.userId];
    }
}

export function overlay(snapshot: Tags, pending: Operation[]): Tags {
    const tags = structuredClone(snapshot);
    for (const op of pending) applyOperation(tags, op);
    return tags;
}

export function shouldMark(event: {
    optimistic?: boolean; message: { id: string; author: { id: string; }; state?: string; };
}, currentUserId: string | undefined, channel: { type: number; recipients: string[]; } | undefined): string | undefined {
    if (event.optimistic || !/^\d{1,20}$/.test(event.message.id) || event.message.state === "SENDING"
        || event.message.state === "SEND_FAILED" || !currentUserId || event.message.author.id !== currentUserId
        || channel?.type !== 1 || channel.recipients.length !== 1) return;
    const recipient = channel.recipients[0];
    return recipient !== currentUserId ? recipient : undefined;
}

export function normalizeUrl(value: string): string {
    const url = new URL(value);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password
        || url.search || url.hash) throw new Error("HTTPS verwenden. HTTP ist nur auf localhost erlaubt.");
    return url.href.replace(/\/$/, "");
}

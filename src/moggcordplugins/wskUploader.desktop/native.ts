/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { app, type IpcMainInvokeEvent, shell } from "electron";

import type { Configuration, Delivery, Job, Ledger, RouteStatus, Snapshot } from "./types";

type Caller = { sender: Pick<IpcMainInvokeEvent["sender"], "id" | "isDestroyed">; };

interface Session {
    caller: Caller;
    accountId: string;
    configuration: Configuration;
    ledger: Ledger;
    jobs: Map<string, Job>;
    defaultLimit: number;
    limitsEnabled: boolean;
    maxBytes: number;
    writes: Promise<void>;
    trashAfterSend: boolean;
    deleteVideosAfterSend: boolean;
}

const STATE_FILE = ".wsk-plugin-state.json";
const FILE_SETTLE_MS = 2000;
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const videoExtensions = new Set([".mp4", ".mov", ".mkv", ".webm"]);
const mediaTypes: Record<string, string> = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
    ".mp4": "video/mp4", ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".webm": "video/webm"
};
const sessions = new Map<string, Session>();
const startingRoots = new Set<string>();
const digestCache = new Map<string, { signature: string; digest: string; }>();

function object(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function day(): string {
    const now = new Date();
    return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

function folderName(value: string): boolean {
    return value !== "." && value !== ".." && basename(value) === value && !/[\\/:\0]/.test(value);
}

function snowflake(value: unknown): value is string {
    return typeof value === "string" && /^\d{15,22}$/.test(value);
}

function inside(root: string, path: string): boolean {
    const part = relative(root, path);
    return part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}

async function configuration(rootSetting: string): Promise<Configuration> {
    const root = await realpath(resolve(rootSetting.trim() || join(app.getPath("downloads"), "WSK")));
    const path = join(root, "config.json");
    if ((await lstat(path)).size > MAX_CONFIG_BYTES) throw new Error("The WSK configuration is too large.");
    const source: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!object(source) || !object(source.channels) || !object(source.guilds)) throw new Error("config.json does not contain valid channel mappings.");
    const routes: Configuration["routes"] = [];
    for (const [server, categories] of Object.entries(source.channels)) {
        if (!folderName(server) || !object(categories) || !snowflake(source.guilds[server])) throw new Error("A server mapping in config.json is invalid.");
        for (const [category, channelId] of Object.entries(categories)) {
            if (!channelId) continue;
            if (!folderName(category) || !snowflake(channelId)) throw new Error("A category or channel ID in config.json is invalid.");
            routes.push({ id: `${server}/${category}`, server, category, channelId, guildId: source.guilds[server] });
        }
    }
    if (!routes.length) throw new Error("config.json does not contain any destination channels.");
    const randomCaptions = Array.isArray(source.randomCaptions)
        ? source.randomCaptions.filter((caption): caption is string => typeof caption === "string" && caption.length <= 2000)
        : [];
    return {
        root, routes, randomCaptions,
        caption: typeof source.defaultCaption === "string" ? source.defaultCaption.slice(0, 2000) : "!Hecho",
        specialServer: typeof source.specialServer === "string" ? source.specialServer : "Velvet",
        specialInterval: typeof source.specialInterval === "number" && Number.isInteger(source.specialInterval) && source.specialInterval > 0 ? source.specialInterval : 5,
        scanInterval: typeof source.scanInterval === "number" && Number.isFinite(source.scanInterval) ? Math.max(source.scanInterval, 5000) : 5000
    };
}

async function loadLedger(root: string): Promise<Ledger> {
    let data: unknown;
    try {
        data = JSON.parse(await readFile(join(root, STATE_FILE), "utf8"));
    } catch (error) {
        if (object(error) && error.code === "ENOENT") return { version: 1, deliveries: {}, limits: {}, specialCount: 0 };
        throw new Error("The WSK delivery history could not be read. It will not be overwritten.");
    }
    if (!object(data) || data.version !== 1 || !object(data.deliveries) || !object(data.limits) || !Number.isSafeInteger(data.specialCount) || Number(data.specialCount) < 0) throw new Error("The saved WSK delivery history is invalid.");
    for (const [key, record] of Object.entries(data.deliveries)) {
        if (!/^\d{15,22}:[a-f0-9]{64}$/.test(key) || !object(record) || !["sending", "sent"].includes(String(record.status)) || typeof record.routeId !== "string" || typeof record.day !== "string" || !snowflake(record.nonce) || (record.status === "sent" && !snowflake(record.messageId))) throw new Error("A saved delivery entry is invalid.");
    }
    if (Object.values(data.limits).some(limit => !Number.isSafeInteger(limit) || Number(limit) < 0)) throw new Error("A saved daily limit is invalid.");
    return { version: 1, deliveries: data.deliveries as Record<string, Delivery>, limits: data.limits as Record<string, number>, specialCount: Number(data.specialCount) };
}

function session(caller: Caller, root: string): Session {
    const current = sessions.get(root);
    if (!current || current.caller.sender.id !== caller.sender.id) throw new Error("This WSK session has ended or is running in another window.");
    return current;
}

function persist(current: Pick<Session, "configuration" | "ledger" | "writes">): Promise<void> {
    const task = current.writes.then(async () => {
        const temporary = join(current.configuration.root, `${STATE_FILE}.${randomUUID()}.tmp`);
        try {
            await writeFile(temporary, JSON.stringify(current.ledger), { flag: "wx" });
            await rename(temporary, join(current.configuration.root, STATE_FILE));
        } catch (error) {
            await unlink(temporary).catch(cleanupError => {
                if (!object(cleanupError) || cleanupError.code !== "ENOENT") throw cleanupError;
            });
            throw error;
        }
    });
    current.writes = task.catch(() => undefined);
    return task;
}

async function mediaPath(config: Configuration, job: Job): Promise<string> {
    const route = config.routes.find(route => route.id === job.route.id);
    if (!route || !folderName(job.filename) || !mediaTypes[extname(job.filename).toLowerCase()]) throw new Error("Invalid media file.");
    const folder = await realpath(join(config.root, route.server, route.category));
    const path = await realpath(join(folder, job.filename));
    if (!inside(config.root, folder) || !inside(folder, path)) throw new Error("The file is outside the WSK folder.");
    if (!(await lstat(join(folder, job.filename))).isFile()) throw new Error("Links and folders cannot be uploaded.");
    return path;
}

async function scan(current: Session): Promise<Snapshot> {
    const { configuration: config, ledger } = current;
    const today = day();
    const records = Object.values(ledger.deliveries);
    const routes: RouteStatus[] = [];
    current.jobs.clear();
    for (const route of config.routes) {
        const status: RouteStatus = {
            route, folder: join(config.root, route.server, route.category), fileCount: 0, queued: 0, held: 0, skipped: 0,
            sentToday: records.filter(record => record.routeId === route.id && record.day === today && record.status === "sent").length,
            limit: ledger.limits[route.id] ?? current.defaultLimit
        };
        routes.push(status);
        const rawFolder = join(config.root, route.server, route.category);
        let folder: string;
        try {
            folder = await realpath(rawFolder);
        } catch (error) {
            if (object(error) && error.code === "ENOENT") continue;
            throw error;
        }
        if (!inside(config.root, folder)) throw new Error(`${route.id} points to a folder outside WSK.`);
        const files = await readdir(folder, { withFileTypes: true });
        status.fileCount = files.filter(file => file.isFile()).length;
        for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
            if (!file.isFile() || !mediaTypes[extname(file.name).toLowerCase()]) continue;
            const path = join(folder, file.name);
            const stat = await lstat(path);
            if (!stat.isFile() || stat.size === 0 || stat.size > current.maxBytes || Date.now() - stat.mtimeMs < FILE_SETTLE_MS) {
                status.skipped++;
                continue;
            }
            const signature = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
            let cached = digestCache.get(path);
            if (cached?.signature !== signature) {
                const hash = createHash("sha256");
                for await (const chunk of createReadStream(path)) hash.update(chunk);
                cached = { signature, digest: hash.digest("hex") };
                if (digestCache.size > 10000) digestCache.clear();
                digestCache.set(path, cached);
            }
            const key = `${route.channelId}:${cached.digest}`;
            const previous = ledger.deliveries[key];
            if (previous) {
                if (previous.status === "sending") status.held++;
                continue;
            }
            if (current.jobs.has(key)) continue;
            const job: Job = { key, route, filename: file.name, size: stat.size, digest: cached.digest };
            current.jobs.set(key, job);
            status.queued++;
            const reserved = records.filter(record => record.routeId === route.id && record.day === today && record.status === "sending").length;
            if (!status.next && (!current.limitsEnabled || status.sentToday + reserved < status.limit)) status.next = job;
        }
    }
    return { configuration: config, routes, limitsEnabled: current.limitsEnabled, sentTotal: records.filter(record => record.status === "sent").length, specialCount: ledger.specialCount };
}

export async function inspect(_: Caller, root: string, defaultLimit: number, maxBytes: number, limitsEnabled = true): Promise<Snapshot> {
    const config = await configuration(root);
    const current = sessions.get(config.root);
    return scan(current ? { ...current, jobs: new Map() } : {
        caller: _, accountId: "", configuration: config, ledger: await loadLedger(config.root), jobs: new Map(),
        defaultLimit, limitsEnabled, maxBytes: Math.min(maxBytes, MAX_MEDIA_BYTES), writes: Promise.resolve(), trashAfterSend: false, deleteVideosAfterSend: false
    });
}

export async function openFolder(_: Caller, root: string, routeId: string): Promise<void> {
    const config = await configuration(root);
    const route = config.routes.find(route => route.id === routeId);
    if (!route) throw new Error("The WSK category was not found.");
    const folder = await realpath(join(config.root, route.server, route.category));
    if (!inside(config.root, folder)) throw new Error("The category is outside the WSK folder.");
    if (!(await lstat(folder)).isDirectory()) throw new Error("The category path is not a folder.");
    const error = await shell.openPath(folder);
    if (error) throw new Error(`The folder could not be opened: ${error}`);
}

export async function begin(caller: Caller, root: string, accountId: string, defaultLimit: number, maxBytes: number, trashAfterSend = false, deleteVideosAfterSend = false, limitsEnabled = true): Promise<Snapshot> {
    if (!snowflake(accountId) || !Number.isSafeInteger(defaultLimit) || defaultLimit < 0 || !Number.isFinite(maxBytes) || maxBytes <= 0 || maxBytes > MAX_MEDIA_BYTES || typeof trashAfterSend !== "boolean" || typeof deleteVideosAfterSend !== "boolean" || typeof limitsEnabled !== "boolean") throw new Error("Invalid WSK settings.");
    const config = await configuration(root);
    const previous = sessions.get(config.root);
    if (startingRoots.has(config.root) || (previous && !previous.caller.sender.isDestroyed())) throw new Error("WSK is already running in another Discord window. Stop it there first.");
    startingRoots.add(config.root);
    try {
        const current: Session = { caller, accountId, configuration: config, ledger: await loadLedger(config.root), jobs: new Map(), defaultLimit, limitsEnabled, maxBytes, writes: Promise.resolve(), trashAfterSend, deleteVideosAfterSend };
        sessions.set(config.root, current);
        return await scan(current);
    } catch (error) {
        sessions.delete(config.root);
        throw error;
    } finally {
        startingRoots.delete(config.root);
    }
}

export function refresh(caller: Caller, root: string): Promise<Snapshot> {
    return scan(session(caller, root));
}

export async function prepare(caller: Caller, root: string, key: string, nonce: string) {
    const current = session(caller, root);
    const job = current.jobs.get(key);
    if (!job || current.ledger.deliveries[key] || !snowflake(nonce)) throw new Error("The file is no longer in the queue.");
    const used = Object.values(current.ledger.deliveries).filter(record => record.routeId === job.route.id && record.day === day()).length;
    if (current.limitsEnabled && used >= (current.ledger.limits[job.route.id] ?? current.defaultLimit)) throw new Error("This category has reached its daily limit.");
    const path = await mediaPath(current.configuration, job);
    const stat = await lstat(path);
    if (stat.size !== job.size || stat.size > current.maxBytes) throw new Error("The file changed during the scan.");
    const data = await readFile(path);
    if (createHash("sha256").update(data).digest("hex") !== job.digest) throw new Error("The file changed during the scan.");
    current.ledger.deliveries[key] = { status: "sending", routeId: job.route.id, day: day(), nonce };
    await persist(current);
    return { data: new Uint8Array(data), type: mediaTypes[extname(job.filename).toLowerCase()] };
}

export async function settle(caller: Caller, root: string, key: string, messageId?: string, definitelyUnsent = false): Promise<void> {
    const current = session(caller, root);
    const delivery = current.ledger.deliveries[key];
    if (delivery?.status !== "sending") throw new Error("The delivery entry was not found.");
    if (messageId) {
        if (!snowflake(messageId)) throw new Error("Discord did not return a valid message ID.");
        delivery.status = "sent";
        delivery.messageId = messageId;
        const route = current.configuration.routes.find(route => route.id === delivery.routeId);
        if (route?.server === current.configuration.specialServer) current.ledger.specialCount++;
    } else if (definitelyUnsent) {
        delete current.ledger.deliveries[key];
    }
    await persist(current);
}

async function removeConfirmed(current: Session, job: Job, permanent: boolean): Promise<void> {
    const { key } = job;
    await current.writes;
    try {
        const saved = (await loadLedger(current.configuration.root)).deliveries[key];
        if (saved?.status !== "sent" || saved.routeId !== job.route.id || saved.messageId !== current.ledger.deliveries[key]?.messageId) throw new Error("The confirmed delivery has not been safely saved.");
        const path = await mediaPath(current.configuration, job);
        const before = await lstat(path);
        if (!before.isFile()) throw new Error("The original path is no longer a regular file.");
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(path)) hash.update(chunk);
        const after = await lstat(path);
        if (!after.isFile() || after.size !== job.size || before.size !== after.size || before.ino !== after.ino || before.dev !== after.dev || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || hash.digest("hex") !== job.digest) throw new Error("The original file changed and has been kept.");
        if (permanent) await unlink(path);
        else await shell.trashItem(path);
        current.jobs.delete(key);
        digestCache.delete(path);
    } catch (error) {
        throw new Error(`The file was sent but could not be ${permanent ? "permanently deleted" : "moved to the Recycle Bin"}: ${error instanceof Error ? error.message : String(error)}`);
    }
}

export async function trashSent(caller: Caller, root: string, key: string): Promise<void> {
    const current = session(caller, root);
    const job = current.jobs.get(key);
    if (!current.trashAfterSend || !job || current.ledger.deliveries[key]?.status !== "sent") throw new Error("Only confirmed deliveries can be removed with the Recycle Bin option enabled.");
    await removeConfirmed(current, job, false);
}

export async function deleteSentVideo(caller: Caller, root: string, key: string): Promise<void> {
    const current = session(caller, root);
    const job = current.jobs.get(key);
    if (!current.deleteVideosAfterSend || !job || !videoExtensions.has(extname(job.filename).toLowerCase()) || current.ledger.deliveries[key]?.status !== "sent") throw new Error("Only confirmed videos can be permanently deleted with the option enabled.");
    await removeConfirmed(current, job, true);
}

export async function cleanupSentVideos(caller: Caller, root: string) {
    const current = session(caller, root);
    if (!current.deleteVideosAfterSend) throw new Error("Permanent video deletion is disabled.");
    const deleted: { filename: string; routeId: string; }[] = [];
    const failures: { filename: string; routeId: string; error: string; }[] = [];
    for (const route of current.configuration.routes) {
        if (!Object.values(current.ledger.deliveries).some(delivery => delivery.routeId === route.id && delivery.status === "sent")) continue;
        const rawFolder = join(root, route.server, route.category);
        let folder: string;
        try {
            folder = await realpath(rawFolder);
        } catch (error) {
            if (object(error) && error.code === "ENOENT") continue;
            throw error;
        }
        if (!inside(root, folder)) throw new Error("The category folder is outside WSK.");
        for (const file of await readdir(folder, { withFileTypes: true })) {
            if (!file.isFile() || !videoExtensions.has(extname(file.name).toLowerCase())) continue;
            try {
                const path = join(folder, file.name);
                const stat = await lstat(path);
                if (!stat.isFile() || Date.now() - stat.mtimeMs < FILE_SETTLE_MS) continue;
                const hash = createHash("sha256");
                for await (const chunk of createReadStream(path)) hash.update(chunk);
                const digest = hash.digest("hex");
                const key = `${route.channelId}:${digest}`;
                const delivery = current.ledger.deliveries[key];
                if (delivery?.status !== "sent" || delivery.routeId !== route.id) continue;
                await removeConfirmed(current, { key, route, filename: file.name, size: stat.size, digest }, true);
                deleted.push({ filename: file.name, routeId: route.id });
            } catch (error) {
                failures.push({ filename: file.name, routeId: route.id, error: error instanceof Error ? error.message : String(error) });
            }
        }
    }
    return { deleted, failures };
}

export async function setLimit(caller: Caller, root: string, routeId: string, limit: number): Promise<void> {
    const config = await configuration(root);
    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("Invalid daily limit.");
    if (startingRoots.has(config.root)) throw new Error("WSK is starting or saving settings. Try again shortly.");
    if (sessions.has(config.root)) {
        const current = session(caller, config.root);
        if (!current.configuration.routes.some(route => route.id === routeId)) throw new Error("Invalid category.");
        current.ledger.limits[routeId] = limit;
        await persist(current);
        return;
    }
    if (!config.routes.some(route => route.id === routeId)) throw new Error("Invalid category.");
    startingRoots.add(config.root);
    try {
        const current = { configuration: config, ledger: await loadLedger(config.root), writes: Promise.resolve() };
        current.ledger.limits[routeId] = limit;
        await persist(current);
    } finally {
        startingRoots.delete(config.root);
    }
}

export function setLimitsEnabled(caller: Caller, root: string, enabled: boolean): void {
    if (typeof enabled !== "boolean") throw new Error("Invalid daily limit option.");
    session(caller, root).limitsEnabled = enabled;
}

export async function end(caller: Caller, root: string): Promise<void> {
    const current = session(caller, root);
    await current.writes;
    sessions.delete(root);
}

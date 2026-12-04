/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { definePluginSettings } from "@api/Settings";
import { Button, TextButton } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, type PluginNative } from "@utils/types";
import type { CloudUpload, MessageJSON } from "@vencord/discord-types";
import { CloudUploadPlatform } from "@vencord/discord-types/enums";
import { ChannelStore, CloudUploader, Constants, PermissionsBits, PermissionStore, RestAPI, showToast, SnowflakeUtils, Toasts, useEffect, UserStore, useState } from "@webpack/common";

import type { Job, Route, Snapshot } from "./types";

const Native = VencordNative.pluginHelpers.WSKUploader as PluginNative<typeof import("./native")>;
const logger = new Logger("WSKUploader");
const cl = classNameFactory("mc-wsk-");
const UPLOAD_TIMEOUT_MS = 3 * 60_000;
const BYTES_PER_MB = 1024 * 1024;
const MAX_RATE_LIMIT_RETRIES = 3;
const RATE_LIMIT_FALLBACK_MS = 60_000;
const RATE_LIMIT_MARGIN_MS = 250;
const MAX_WAIT_CHUNK_MS = 60_000;
const OVERVIEW_REFRESH_MS = 2000;
const MAX_LOG_ENTRIES = 100;

const settings = definePluginSettings({
    controlPanel: {
        type: OptionType.COMPONENT,
        description: "Upload dashboard.",
        component: () => <ControlPanel />
    },
    folder: {
        type: OptionType.STRING,
        description: "WSK folder containing config.json. Leave empty for Downloads/WSK. Applies on next Start.",
        default: ""
    },
    sendIntervalSeconds: {
        type: OptionType.NUMBER,
        description: "Seconds between uploads. Minimum 5 seconds.",
        default: 10,
        isValid: value => Number.isFinite(value) && value >= 5 && value <= 3600
    },
    dailyLimit: {
        type: OptionType.NUMBER,
        description: "Default daily limit for categories without a custom limit.",
        hidden: true,
        default: 5,
        isValid: value => Number.isSafeInteger(value) && value >= 0
    },
    dailyLimitsEnabled: {
        type: OptionType.BOOLEAN,
        description: "Enable per-category daily limits using the dashboard button.",
        hidden: true,
        default: false
    },
    maxFileSizeMB: {
        type: OptionType.NUMBER,
        description: "Maximum file size in MB, up to 100. Match your Discord upload limit.",
        default: 10,
        isValid: value => Number.isFinite(value) && value > 0 && value <= 100
    },
    trashAfterSend: {
        type: OptionType.BOOLEAN,
        description: "Move other sent media to the Recycle Bin after confirmation. Applies on next Start.",
        default: false
    },
    deleteVideosAfterSend: {
        type: OptionType.BOOLEAN,
        description: "Permanently delete confirmed videos, including previously sent videos on Start. No Recycle Bin. Applies on next Start.",
        default: true
    }
});

interface ViewState {
    active: boolean;
    busy: boolean;
    limitBusy?: boolean;
    text: string;
    error?: string;
    scanError?: string;
    snapshot?: Snapshot;
    lastSent?: string;
    current?: Job;
    phase: "idle" | "preparing" | "uploading" | "sending" | "deleting" | "cooldown" | "completed";
    logs: { id: number; time: number; message: string; level: "info" | "success" | "error"; }[];
}

interface Run {
    stopped: boolean;
    accountId: string;
    root?: string;
    trashAfterSend: boolean;
    deleteVideosAfterSend: boolean;
    cancelUpload?: () => void;
    wake?: () => void;
}

let view: ViewState = { active: false, busy: false, text: "Ready to start.", phase: "idle", logs: [] };
let logId = 0;
let activeRun: Run | undefined;
let resumeAt = 0;
const listeners = new Set<(state: ViewState) => void>();

function update(state: Partial<ViewState>): void {
    if (state.text && state.text !== view.text) state.logs = [{ id: logId++, time: Date.now(), message: state.text, level: state.error ? "error" as const : state.phase === "completed" ? "success" as const : "info" as const }, ...view.logs].slice(0, MAX_LOG_ENTRIES);
    view = { ...view, ...state };
    listeners.forEach(listener => listener(view));
}

function log(message: string, level: "info" | "success" | "error" = "info"): void {
    update({ logs: [{ id: logId++, time: Date.now(), message, level }, ...view.logs].slice(0, MAX_LOG_ENTRIES) });
}

function errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (typeof error === "object" && error !== null) {
        const detail = error as { message?: string; body?: { message?: string; }; status?: number; };
        return detail.body?.message ?? detail.message ?? (detail.status ? `Discord returned HTTP ${detail.status}.` : "The upload failed.");
    }
    return String(error);
}

function ensureRun(run: Run): void {
    if (run.stopped) throw new Error("Sending was stopped.");
    if (UserStore.getCurrentUser()?.id !== run.accountId) throw new Error("The Discord account changed. Restart WSK in the intended account.");
}

function wait(run: Run, milliseconds: number): Promise<void> {
    return new Promise(resolve => {
        const finish = () => {
            clearTimeout(timer);
            run.wake = undefined;
            resolve();
        };
        const timer = setTimeout(finish, milliseconds);
        run.wake = finish;
        if (run.stopped) finish();
    });
}

interface RateLimitResponse {
    status?: number;
    body?: { retry_after?: number; global?: boolean; };
    headers?: Record<string, string | number | undefined>;
}

function rateLimitResponse(value: unknown): RateLimitResponse {
    return typeof value === "object" && value !== null ? value as RateLimitResponse : {};
}

function headerSeconds(response: RateLimitResponse, name: string): number {
    const entry = Object.entries(response.headers ?? {}).find(([key]) => key.toLowerCase() === name);
    const seconds = Number(entry?.[1]);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

async function withRateLimit<T>(run: Run, operation: () => Promise<T>): Promise<T> {
    for (let retry = 0; ; retry++) {
        ensureRun(run);
        while (resumeAt > Date.now()) {
            await wait(run, Math.min(resumeAt - Date.now(), MAX_WAIT_CHUNK_MS));
            ensureRun(run);
        }
        try {
            const result = await operation();
            const response = rateLimitResponse(result);
            const remaining = Object.entries(response.headers ?? {}).find(([key]) => key.toLowerCase() === "x-ratelimit-remaining")?.[1];
            const reset = headerSeconds(response, "x-ratelimit-reset-after");
            if (remaining !== undefined && Number(remaining) === 0 && reset) resumeAt = Math.max(resumeAt, Date.now() + reset * 1000 + RATE_LIMIT_MARGIN_MS);
            return result;
        } catch (error) {
            const response = rateLimitResponse(error);
            if (response.status !== 429) throw error;
            if (retry >= MAX_RATE_LIMIT_RETRIES) throw new Error("Discord is still rate limiting uploads. Sending stopped and the file has been kept.");
            const bodySeconds = Number(response.body?.retry_after);
            const seconds = Math.max(Number.isFinite(bodySeconds) && bodySeconds > 0 ? bodySeconds : 0, headerSeconds(response, "retry-after"), headerSeconds(response, "x-ratelimit-reset-after"));
            const delay = (seconds ? seconds * 1000 : RATE_LIMIT_FALLBACK_MS) + RATE_LIMIT_MARGIN_MS;
            resumeAt = Math.max(resumeAt, Date.now() + delay);
            update({ text: `Discord${response.body?.global ? " global" : ""} rate limit: retrying in ${Math.ceil(delay / 1000)} seconds.` });
        }
    }
}

function uploadFile(run: Run, job: Job, file: File): Promise<{ id: string; filename: string; uploaded_filename: string; }> {
    return new Promise((resolve, reject) => {
        const upload: CloudUpload = new CloudUploader({ file, platform: CloudUploadPlatform.WEB }, job.route.channelId);
        let finished = false;
        const cleanup = () => {
            clearTimeout(timer);
            run.cancelUpload = undefined;
            upload.removeListener("complete", complete);
            upload.removeListener("error", failed);
        };
        const fail = (error: unknown) => {
            if (finished) return;
            finished = true;
            cleanup();
            upload.cancel();
            reject(error);
        };
        const complete = () => {
            if (finished) return;
            if (!upload.uploadedFilename) return fail(new Error("Discord did not confirm the file upload."));
            finished = true;
            cleanup();
            resolve({ id: "0", filename: upload.filename, uploaded_filename: upload.uploadedFilename });
        };
        const failed = () => fail(upload.error ?? new Error("The file upload failed."));
        const timer = setTimeout(() => fail(new Error("The file upload timed out.")), UPLOAD_TIMEOUT_MS);
        run.cancelUpload = () => fail(new Error("Sending was stopped."));
        upload.on("complete", complete);
        upload.on("error", failed);
        try {
            void Promise.resolve(upload.upload()).catch(fail);
        } catch (error) {
            fail(error);
        }
    });
}

async function sendJob(run: Run, snapshot: Snapshot, job: Job): Promise<void> {
    ensureRun(run);
    const channel = ChannelStore.getChannel(job.route.channelId);
    if (!channel || channel.guild_id !== job.route.guildId) throw new Error(`The destination channel for ${job.route.id} is unavailable in this account.`);
    if (!PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel) || !PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel) || !PermissionStore.can(PermissionsBits.ATTACH_FILES, channel)) throw new Error(`Missing file upload permissions for ${job.route.id}.`);
    const nonce = SnowflakeUtils.fromTimestamp(Date.now());
    const { configuration: config } = snapshot;
    let { caption } = config;
    if (job.route.server === config.specialServer && config.randomCaptions.length && (snapshot.specialCount + 1) % config.specialInterval === 0) caption = config.randomCaptions[Math.floor(Math.random() * config.randomCaptions.length)];
    update({ current: job, phase: "preparing", text: `Preparing ${job.filename} for ${channelLabel(job.route)}.` });
    await Native.prepare(run.root!, job.key, nonce).then(async result => {
        let postStarted = false;
        try {
            ensureRun(run);
            const file = new File([new Uint8Array(result.data).buffer], job.filename, { type: result.type });
            update({ phase: "uploading", text: `Uploading ${job.filename} to ${channelLabel(job.route)}.` });
            const attachment = await withRateLimit(run, () => uploadFile(run, job, file));
            ensureRun(run);
            const response = await withRateLimit(run, async () => {
                ensureRun(run);
                update({ phase: "sending", text: `Sending ${job.filename} to ${channelLabel(job.route)}.` });
                postStarted = true;
                try {
                    return await RestAPI.post({
                        url: Constants.Endpoints.MESSAGES(channel.id),
                        retries: 0,
                        body: {
                            content: caption,
                            nonce,
                            enforce_nonce: true,
                            allowed_mentions: { parse: [] },
                            attachments: [attachment]
                        }
                    }) as { body?: Pick<MessageJSON, "id">; };
                } catch (error) {
                    if (rateLimitResponse(error).status === 429) postStarted = false;
                    throw error;
                }
            });
            if (!response.body?.id) throw new Error("Discord did not confirm delivery. Check the destination before sending this file again.");
            await Native.settle(run.root!, job.key, response.body.id);
            update({ lastSent: `${job.route.id}: ${job.filename}`, text: `Confirmed: ${job.filename} sent to ${channelLabel(job.route)}.` });
            log(`Delivered ${job.filename} · ${job.route.id} · Message ${response.body.id}`, "success");
            const deleteVideo = run.deleteVideosAfterSend && result.type.startsWith("video/");
            if (deleteVideo || run.trashAfterSend) {
                try {
                    update({ phase: "deleting", text: `${deleteVideo ? "Deleting" : "Recycling"} ${job.filename}.` });
                    if (deleteVideo) await Native.deleteSentVideo(run.root!, job.key);
                    else await Native.trashSent(run.root!, job.key);
                } catch (error) {
                    update({ error: errorMessage(error) });
                    log(errorMessage(error), "error");
                    throw error;
                }
                update({ text: `${job.filename} was sent and ${deleteVideo ? "permanently deleted locally" : "moved to the Recycle Bin"}.` });
                log(`${deleteVideo ? "Permanently deleted" : "Recycled"}: ${job.route.id}/${job.filename}`, "success");
            }
        } catch (error) {
            if (!postStarted) await Native.settle(run.root!, job.key, undefined, true);
            throw error;
        }
    });
}

async function startSending(): Promise<void> {
    if (activeRun || view.busy || view.limitBusy) return;
    const accountId = UserStore.getCurrentUser()?.id;
    if (!accountId) return update({ error: "Sign in to Discord first." });
    const run: Run = { stopped: false, accountId, trashAfterSend: settings.store.trashAfterSend, deleteVideosAfterSend: settings.store.deleteVideosAfterSend };
    activeRun = run;
    let batchHasActivity = false;
    const isComplete = (snapshot: Snapshot) => batchHasActivity && !view.error && !view.scanError && snapshot.routes.every(route => route.queued === 0 && route.held === 0 && route.skipped === 0);
    update({ active: true, busy: true, error: undefined, current: undefined, phase: "preparing", text: "Reading local media folders." });
    try {
        let snapshot = await Native.begin(settings.store.folder, accountId, settings.store.dailyLimit, settings.store.maxFileSizeMB * BYTES_PER_MB, run.trashAfterSend, run.deleteVideosAfterSend, settings.store.dailyLimitsEnabled);
        run.root = snapshot.configuration.root;
        ensureRun(run);
        if (run.deleteVideosAfterSend) {
            update({ phase: "deleting", text: "Checking previously confirmed videos for local cleanup." });
            const cleanup = await Native.cleanupSentVideos(run.root);
            batchHasActivity = cleanup.deleted.length > 0;
            for (const file of cleanup.deleted) log(`Permanently deleted previously sent video: ${file.routeId}/${file.filename}`, "success");
            for (const file of cleanup.failures) log(`Kept ${file.routeId}/${file.filename}: ${file.error}`, "error");
            if (cleanup.failures.length) update({ error: "Some previously sent videos could not be deleted. See the activity log." });
            snapshot = await Native.refresh(run.root);
        }
        let routeIndex = 0;
        while (!run.stopped) {
            ensureRun(run);
            update({ snapshot });
            let job: Job | undefined;
            for (let offset = 0; offset < snapshot.routes.length; offset++) {
                const index = (routeIndex + offset) % snapshot.routes.length;
                job = snapshot.routes[index].next;
                if (job) {
                    routeIndex = (index + 1) % snapshot.routes.length;
                    break;
                }
            }
            if (job) {
                await sendJob(run, snapshot, job);
                batchHasActivity = true;
                if (!run.stopped) {
                    snapshot = await Native.refresh(run.root);
                    const completed = isComplete(snapshot);
                    update({ snapshot, phase: completed ? "completed" : "cooldown", current: completed ? undefined : job, text: completed ? "All uploads completed. Watching for new files." : `Next upload in ${Math.max(settings.store.sendIntervalSeconds, 5)} seconds.` });
                }
                await wait(run, Math.max(settings.store.sendIntervalSeconds, 5) * 1000);
            } else {
                const completed = isComplete(snapshot);
                update({ phase: completed ? "completed" : "idle", current: undefined, text: completed ? "All uploads completed. Watching for new files." : settings.store.dailyLimitsEnabled ? "Watching folders. Waiting for new files or daily limits." : "Watching folders for new files." });
                await wait(run, snapshot.configuration.scanInterval);
            }
            if (!run.stopped) snapshot = await Native.refresh(run.root);
        }
    } catch (error) {
        logger.warn("WSK upload queue stopped", error);
        if (!run.stopped) {
            const message = errorMessage(error);
            update({ error: message, text: `Sending stopped: ${message}` });
            showToast(`WSK stopped: ${message}`, Toasts.Type.FAILURE);
        }
    } finally {
        if (run.root) {
            try {
                const snapshot = await Native.refresh(run.root);
                update({ snapshot });
            } catch (error) {
                logger.warn("Could not refresh final WSK statistics", error);
            }
            try {
                await Native.end(run.root);
            } catch (error) {
                logger.error("Could not release WSK session", error);
                update({ error: errorMessage(error) });
            }
        }
        activeRun = undefined;
        update({ active: false, busy: false, phase: "idle", current: undefined, text: view.error ? "Stopped because of an error." : "Ready to start." });
    }
}

function stopSending(): void {
    if (!activeRun) return;
    activeRun.stopped = true;
    activeRun.cancelUpload?.();
    activeRun.wake?.();
    update({ active: false, phase: "idle", text: "Stopping. Finishing any delivery already in progress." });
}

async function changeLimit(routeId: string, value: string): Promise<void> {
    const run = activeRun;
    const limit = Number(value);
    const root = run?.root ?? view.snapshot?.configuration.root;
    if (!root || run?.stopped || !settings.store.dailyLimitsEnabled || !value.trim() || !Number.isSafeInteger(limit) || limit < 0) return;
    update({ limitBusy: true });
    try {
        await Native.setLimit(root, routeId, limit);
        if (view.snapshot) update({ snapshot: { ...view.snapshot, routes: view.snapshot.routes.map(route => route.route.id === routeId ? { ...route, limit } : route) } });
        log(`Daily limit saved: ${routeId} · ${limit}`);
        run?.wake?.();
    } catch (error) {
        update({ error: errorMessage(error) });
    } finally {
        update({ limitBusy: false });
    }
}

async function toggleDailyLimits(): Promise<void> {
    if (view.limitBusy || (view.busy && (!activeRun?.root || activeRun.stopped))) return;
    const enabled = !settings.store.dailyLimitsEnabled;
    update({ limitBusy: true });
    try {
        if (activeRun?.root) await Native.setLimitsEnabled(activeRun.root, enabled);
        settings.store.dailyLimitsEnabled = enabled;
        if (view.snapshot) update({ snapshot: { ...view.snapshot, limitsEnabled: enabled } });
        log(`Daily limits ${enabled ? "enabled. Set a separate limit for each category; 0 pauses it." : "disabled. Upload rate limits still apply."}`);
        activeRun?.wake?.();
    } catch (error) {
        update({ error: errorMessage(error) });
    } finally {
        update({ limitBusy: false });
    }
}

async function openFolder(root: string, routeId: string): Promise<void> {
    try {
        await Native.openFolder(root, routeId);
    } catch (error) {
        update({ error: errorMessage(error) });
    }
}

function ControlPanelComponent() {
    const [state, setState] = useState(view);
    useEffect(() => {
        listeners.add(setState);
        let disposed = false;
        let refreshing = false;
        const refresh = async () => {
            if (refreshing) return;
            refreshing = true;
            const run = activeRun;
            const { folder } = settings.store;
            const previousSnapshot = view.snapshot;
            try {
                const snapshot = await Native.inspect(run?.root ?? folder, settings.store.dailyLimit, settings.store.maxFileSizeMB * BYTES_PER_MB, settings.store.dailyLimitsEnabled);
                if (!disposed && run === activeRun && folder === settings.store.folder && previousSnapshot === view.snapshot) {
                    const pending = view.phase === "completed" && snapshot.routes.some(route => route.queued > 0 || route.held > 0 || route.skipped > 0);
                    update({ snapshot, scanError: undefined, ...(pending ? { phase: "idle", text: "Folders changed. Waiting for the next upload." } as const : {}) });
                }
            } catch (error) {
                if (!disposed && run === activeRun && folder === settings.store.folder) update({ scanError: errorMessage(error) });
            } finally {
                refreshing = false;
            }
        };
        void refresh();
        const timer = setInterval(() => void refresh(), OVERVIEW_REFRESH_MS);
        return () => {
            disposed = true;
            clearInterval(timer);
            listeners.delete(setState);
        };
    }, []);
    const { snapshot } = state;
    const limitsEnabled = snapshot?.limitsEnabled ?? settings.store.dailyLimitsEnabled;
    const sentToday = snapshot?.routes.reduce((total, route) => total + route.sentToday, 0) ?? 0;
    const held = snapshot?.routes.reduce((total, route) => total + route.held, 0) ?? 0;
    const fileCount = snapshot?.routes.reduce((total, route) => total + route.fileCount, 0) ?? 0;
    return (
        <section className={cl("panel")} data-active={state.active} data-completed={state.phase === "completed"}>
            <div className={cl("toolbar")}>
                <span className={cl("live")}><span className={cl("dot")} />{state.phase === "completed" ? "COMPLETED" : state.active ? "LIVE" : state.busy ? "STOPPING" : "STANDBY"}</span>
                <div className={cl("actions")}>
                    <Button disabled={state.busy || !!state.limitBusy} onClick={() => void startSending()}>Start</Button>
                    <Button disabled={!state.active} variant="dangerPrimary" onClick={stopSending}>Stop</Button>
                    <Button variant="secondary" aria-pressed={limitsEnabled} disabled={state.limitBusy || (state.busy && (!activeRun?.root || !state.active))} onClick={() => void toggleDailyLimits()}>Daily limits: {limitsEnabled ? "ON" : "OFF"}</Button>
                </div>
            </div>
            <div className={cl("current")} data-active={state.busy && !!state.current} data-completed={state.phase === "completed"}>
                <div className={cl("current-heading")}><span>{state.phase === "completed" ? "Batch complete" : state.current ? state.phase : "Current upload"}</span><span>{state.current ? `${(state.current.size / BYTES_PER_MB).toFixed(1)} MB` : "AUTO SYNC · 2s"}</span></div>
                <h3 title={state.current?.filename}>{state.phase === "completed" && <span className={cl("complete-check")} aria-hidden="true">✓</span>}{state.phase === "completed" ? "All uploads completed" : state.current?.filename ?? "Ready when you are"}</h3>
                {state.current && <p className={cl("destination")}>{channelLabel(state.current.route)} · {state.current.route.id}</p>}
                <p role="status">{state.text}</p>
                <div className={cl("activity-track")} aria-hidden="true"><span /></div>
            </div>
            {state.error && <p className={cl("error")} role="alert">{state.error}</p>}
            {state.scanError && <p className={cl("error")} role="alert">{state.scanError}</p>}
            {!snapshot && !state.scanError && <p>Loading overview …</p>}
            {snapshot && (
                <>
                    <div className={cl("stats")}>
                        <div><strong>{fileCount}</strong><span>Local files</span></div>
                        <div><strong>{sentToday}</strong><span>Sent today</span></div>
                        <div><strong>{snapshot.sentTotal}</strong><span>Confirmed sends</span></div>
                    </div>
                    {held > 0 && <p className={cl("note")}>{held} unconfirmed deliveries held. Originals kept.</p>}
                    <div className={cl("table-wrap")}>
                        <table className={cl("table")}>
                            <thead><tr><th>Category</th><th>Destination</th><th>{limitsEnabled ? "Today / Limit" : "Sent today"}</th><th>Local files</th></tr></thead>
                            <tbody>
                                {snapshot.routes.map(({ route, folder, sentToday, limit, fileCount }) => (
                                    <tr key={route.id} data-current={state.busy && state.current?.route.id === route.id}>
                                        <td><TextButton className={cl("folder-link")} variant="link" title={`${folder}\nOpen in Explorer`} onClick={() => void openFolder(snapshot.configuration.root, route.id)}>{route.id}</TextButton></td>
                                        <td className={cl("channel")} title={`Channel ID: ${route.channelId}`}>{channelLabel(route)}</td>
                                        <td>{sentToday}{limitsEnabled && <> / <input aria-label={`Daily limit for ${route.id}`} defaultValue={limit} disabled={state.limitBusy || (state.busy && !state.active)} key={limit} min={0} onBlur={event => void changeLimit(route.id, event.currentTarget.value)} step={1} type="number" /></>}</td>
                                        <td>{fileCount}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
            <div className={cl("log-panel")}>
                <div className={cl("log-heading")}><h4>Activity log</h4><TextButton variant="link" onClick={() => update({ logs: [] })}>Clear</TextButton></div>
                <ol className={cl("log")} role="log" aria-live="polite" aria-relevant="additions">
                    {state.logs.map(entry => <li key={entry.id} data-level={entry.level}><time>{new Date(entry.time).toLocaleTimeString("en-GB")}</time><span>{entry.message}</span></li>)}
                </ol>
                {!state.logs.length && <p className={cl("note")}>No uploads yet. File activity appears here.</p>}
                {state.lastSent && <p className={cl("note")}>Last sent: {state.lastSent}</p>}
            </div>
            <details className={cl("note")}>
                <summary>Safety & cleanup</summary>
                <p>Confirmed videos are permanently deleted locally when enabled, including old matching videos on Start. This bypasses the Recycle Bin. Unconfirmed or changed files are kept. Stop the old WSK script first. User account automation may result in a Discord ban.</p>
            </details>
        </section>
    );
}

const ControlPanel = ErrorBoundary.wrap(ControlPanelComponent, { message: "The WSK dashboard could not be displayed." });

function channelLabel(route: Route): string {
    const channel = ChannelStore.getChannel(route.channelId);
    if (!channel || channel.guild_id !== route.guildId || !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel) || !channel.name || /^_+hidden_+$/i.test(channel.name)) return `Unavailable (ID: ${route.channelId})`;
    return `#${channel.name}`;
}

export default definePlugin({
    name: "WSKUploader",
    description: "Local media uploads, live activity and confirmed video cleanup.",
    authors: [{ name: "Moggcord", id: 0n }],
    enabledByDefault: true,
    settings,
    stop: stopSending
});

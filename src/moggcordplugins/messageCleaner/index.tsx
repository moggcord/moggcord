/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, MessageJSON, User } from "@vencord/discord-types";
import { ChannelType, MessageType } from "@vencord/discord-types/enums";
import { Alerts, ChannelStore, Constants, Menu, RestAPI, showToast, Toasts, UserStore } from "@webpack/common";

const settings = definePluginSettings({
    enabled: {
        type: OptionType.BOOLEAN,
        description: "Enable the MessageCleaner plugin",
        default: true
    },
    targetChannelId: {
        type: OptionType.STRING,
        description: "Channel ID to clean (leave empty to use the context menu)",
        default: ""
    },
    delayBetweenDeletes: {
        type: OptionType.SLIDER,
        description: "Delay between each deletion (ms) — to avoid rate limiting",
        default: 1000,
        markers: [100, 500, 1000, 2000, 5000],
        minValue: 100,
        maxValue: 10000,
        stickToMarkers: false
    },
    batchSize: {
        type: OptionType.SLIDER,
        description: "Number of messages to process per batch",
        default: 50,
        markers: [10, 25, 50, 100],
        minValue: 1,
        maxValue: 100,
        stickToMarkers: false
    },
    showProgress: {
        type: OptionType.BOOLEAN,
        description: "Show progress in real time",
        default: true
    },
    debugMode: {
        type: OptionType.BOOLEAN,
        description: "Debug mode (detailed logs)",
        default: false
    },
    skipSystemMessages: {
        type: OptionType.BOOLEAN,
        description: "Ignore system messages (join/leave, etc.)",
        default: true
    },
    skipReplies: {
        type: OptionType.BOOLEAN,
        description: "Ignore message replies",
        default: false
    },
    maxAge: {
        type: OptionType.SLIDER,
        description: "Maximum message age to delete (days, 0 = no limit)",
        default: 0,
        markers: [0, 1, 7, 30, 90],
        minValue: 0,
        maxValue: 365,
        stickToMarkers: false
    }
});

const logger = new Logger("MessageCleaner");
const channelTypes = new Set([ChannelType.GUILD_TEXT, ChannelType.DM, ChannelType.GROUP_DM, ChannelType.GUILD_ANNOUNCEMENT,
    ChannelType.ANNOUNCEMENT_THREAD, ChannelType.PUBLIC_THREAD, ChannelType.PRIVATE_THREAD, ChannelType.GUILD_VOICE, ChannelType.GUILD_STAGE_VOICE]);
const maxRetries = 3;
const maxTimeout = 2_147_483_647;
const cancelled = new Error("Cleanup stopped.");
interface CleanupJob { channelId: string; userId: string; cancelled: boolean; wake?: () => void; }
interface RestResponse { status?: number; body?: unknown; }
let activeJob: CleanupJob | undefined;
let running = false;
let cleaningStats = { total: 0, deleted: 0, failed: 0, skipped: 0, startTime: 0 };

function checkJob(job: CleanupJob) {
    if (!running || activeJob !== job || job.cancelled || !settings.store.enabled || UserStore.getCurrentUser()?.id !== job.userId)
        throw cancelled;
}

async function wait(job: CleanupJob, milliseconds: number) {
    checkJob(job);
    await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); job.wake = undefined; resolve(); };
        const timer = setTimeout(done, milliseconds);
        job.wake = done;
    });
    checkJob(job);
}

async function request(job: CleanupJob, execute: () => Promise<RestResponse>): Promise<RestResponse> {
    for (let attempt = 0; ; attempt++) {
        checkJob(job);
        try {
            const response = await execute();
            checkJob(job);
            if (response?.status && response.status >= 400) throw response;
            return response;
        } catch (error) {
            checkJob(job);
            const failure = error as { status?: number; statusCode?: number; body?: { retry_after?: number; }; };
            if ((failure?.status ?? failure?.statusCode) !== 429 || attempt >= maxRetries) throw error;
            const milliseconds = Number(failure.body?.retry_after) * 1000;
            if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > maxTimeout) throw error;
            if (settings.store.debugMode) logger.debug("Rate limited. Waiting before retrying.");
            await wait(job, milliseconds);
        }
    }
}

function canDeleteMessage(message: MessageJSON, job: CleanupJob): boolean {
    if (!message || !/^\d+$/.test(message.id) || message.channel_id !== job.channelId || message.author?.id !== job.userId) return false;
    if (settings.store.skipSystemMessages && message.type !== MessageType.DEFAULT && message.type !== MessageType.REPLY) return false;
    if (settings.store.skipReplies && (message.type === MessageType.REPLY || message.message_reference
        || ("messageReference" in message && message.messageReference))) return false;
    if (settings.store.maxAge > 0) {
        const timestamp = new Date(message.timestamp).getTime();
        if (!Number.isFinite(timestamp) || timestamp <= 0 || Date.now() - timestamp > settings.store.maxAge * 86_400_000) return false;
    }
    return true;
}

async function cleanChannel(channelId: string, userId: string) {
    const channel = ChannelStore.getChannel(channelId);
    if (!running || !settings.store.enabled || activeJob || UserStore.getCurrentUser()?.id !== userId || !channel || !channelTypes.has(channel.type)) return;
    const job: CleanupJob = { channelId, userId, cancelled: false };
    activeJob = job;
    cleaningStats = { total: 0, deleted: 0, failed: 0, skipped: 0, startTime: Date.now() };
    const batchSize = Math.min(100, Math.max(1, Math.floor(Number(settings.store.batchSize) || 50)));
    const delay = Math.min(10_000, Math.max(100, Number(settings.store.delayBetweenDeletes) || 1000));
    let before: string | undefined;
    try {
        for (;;) {
            const response = await request(job, () => RestAPI.get({ url: Constants.Endpoints.MESSAGES(channelId), query: { limit: batchSize, ...(before && { before }) }, retries: 0 }));
            if (!Array.isArray(response?.body)) throw new Error("Discord did not return a message list.");
            const messages: MessageJSON[] = response.body;
            if (!messages.length) break;
            const next = messages[messages.length - 1]?.id;
            if (typeof next !== "string" || !/^\d+$/.test(next)
                || new Set(messages.map(message => message?.id)).size !== messages.length
                || !messages.every(message => message && /^\d+$/.test(message.id) && (!before || BigInt(message.id) < BigInt(before))))
                throw new Error("Discord returned a repeated message page.");
            cleaningStats.total += messages.length;
            for (const message of messages) {
                checkJob(job);
                if (!canDeleteMessage(message, job)) { cleaningStats.skipped++; continue; }
                await request(job, () => RestAPI.del({ url: Constants.Endpoints.MESSAGE(channelId, message.id), retries: 0 }));
                cleaningStats.deleted++;
                await wait(job, delay);
            }
            before = next;
            if (messages.length < batchSize) break;
        }
        checkJob(job);
        showToast(`Cleanup finished: ${cleaningStats.deleted} deleted, ${cleaningStats.skipped} skipped.`, Toasts.Type.SUCCESS);
    } catch (error) {
        if (error === cancelled) showToast("Cleanup stopped.");
        else {
            cleaningStats.failed++;
            logger.error("Cleanup stopped before completion", error);
            showToast(`Cleanup stopped after ${cleaningStats.deleted} deletions. Discord could not complete the request.`, Toasts.Type.FAILURE);
        }
    } finally {
        if (activeJob === job) activeJob = undefined;
    }
}

function stopCleaning() {
    if (!activeJob) return;
    activeJob.cancelled = true;
    activeJob.wake?.();
}

function accountChanged() {
    if (activeJob && UserStore.getCurrentUser()?.id !== activeJob.userId) stopCleaning();
}

function confirmCleanup(channelId: string) {
    const channel = ChannelStore.getChannel(channelId), userId = UserStore.getCurrentUser()?.id;
    if (!running || !settings.store.enabled || activeJob || !userId || !channel || !channelTypes.has(channel.type)) return;
    Alerts.show({
        title: "Clean your messages?",
        body: `Delete your own messages in ${channel.name || "this private conversation"}? This cannot be undone. Your cleanup filters still apply.`,
        confirmText: "Delete my messages",
        cancelText: "Cancel",
        onConfirm: () => {
            if (UserStore.getCurrentUser()?.id !== userId) { showToast("Cleanup cancelled because the account changed.", Toasts.Type.FAILURE); return; }
            return cleanChannel(channelId, userId);
        }
    });
}

const ChannelContextMenuPatch: NavContextMenuPatchCallback = (children, { channel }: { channel?: Channel; } = {}) => {
    if (!channel || !channelTypes.has(channel.type) || !settings.store.enabled) return;
    const group = findGroupChildrenByChildId(["mark-channel-read", "close-dm", "leave-channel"], children) ?? children;
    group.push(<Menu.MenuSeparator key="message-cleaner-separator" />);
    if (activeJob) {
        if (settings.store.showProgress) group.push(
            <Menu.MenuItem key="cleaning-status" id="vc-cleaning-status" label={`Cleaning: ${cleaningStats.deleted} deleted, ${cleaningStats.skipped} skipped`} disabled={true} />
        );
        group.push(<Menu.MenuItem key="stop-cleaning" id="vc-stop-cleaning" label="Stop cleanup" color="danger" action={stopCleaning} />);
    } else group.push(
        <Menu.MenuItem key="clean-messages" id="vc-clean-messages" label="Clean my messages" color="danger" action={() => confirmCleanup(channel.id)} />
    );
};

const UserContextMenuPatch: NavContextMenuPatchCallback = (children, { user, channel }: { user?: User; channel?: Channel; } = {}) => {
    const channelId = user?.id ? ChannelStore.getDMFromUserId(user.id) : channel?.type === ChannelType.DM ? channel.id : undefined;
    const dm = channelId ? ChannelStore.getChannel(channelId) : undefined;
    if (dm?.type === ChannelType.DM) ChannelContextMenuPatch(children, { channel: dm });
};

export default definePlugin({
    name: "MessageCleaner",
    enabledByDefault: false,
    description: "Cleans your own messages in a channel with rate limiting and statistics.",
    authors: [{ name: "Bash", id: 1327483363518582784n }],
    dependencies: ["ContextMenuAPI"],
    settings,
    contextMenus: {
        "channel-context": ChannelContextMenuPatch,
        "gdm-context": ChannelContextMenuPatch,
        "user-context": UserContextMenuPatch
    },
    start() {
        running = true;
        UserStore.addChangeListener(accountChanged);
    },
    stop() {
        running = false;
        UserStore.removeChangeListener(accountChanged);
        stopCleaning();
    }
});

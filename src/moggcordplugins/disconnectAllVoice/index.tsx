/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import type { Guild } from "@vencord/discord-types";
import { Alerts, ChannelStore, Menu, PermissionsBits, PermissionStore, RestAPI, showToast, Toasts, UserStore, VoiceStateStore } from "@webpack/common";

const logger = new Logger("DisconnectAllVoice");

/** People go out in groups of this size, as long as Discord takes that many */
const AT_ONCE = 10;
/** Discord's code for someone who left in the meantime */
const NOT_IN_VOICE = 40032;
const MAX_REFUSED_IN_A_ROW = 3;
/** After a longer break nobody expects people to be disconnected anymore */
const LONGEST_BREAK_MS = 60_000;
const BREAK_MARGIN_MS = 250;
const SECOND_ROUND_AFTER_MS = 1000;

interface Run {
    accountId: string;
    disconnected: Set<string>;
    refused: Set<string>;
    /** The voice states Discord has answered for. It may go on showing them for a while after people are out. */
    handled: WeakSet<object>;
    refusedInARow: number;
    /** Why Discord refused last */
    reason?: string;
    /** How many requests Discord took since its last break, and how many it takes in a row */
    taken: number;
    limit: number;
    /** When Discord accepts the next request */
    nextAt: number;
    toldAboutLimit: boolean;
    stopped: boolean;
    problem?: string;
    wake?(): void;
}

interface Result {
    userId: string;
    state?: object;
    done: boolean;
    answer?: Answer;
}

interface Answer {
    status?: number;
    headers?: Record<string, string>;
    body?: { code?: number; message?: string; retry_after?: number; };
}

const runs = new Map<string, Run>();

/** Everyone else in the voice channels of this server where you may move people */
function getOthersInVoice(guildId: string) {
    const myId = UserStore.getCurrentUser()?.id;

    return Object.values(VoiceStateStore.getVoiceStates(guildId))
        .filter(({ userId, channelId }) => {
            const channel = channelId ? ChannelStore.getChannel(channelId) : null;
            return userId !== myId && channel != null && PermissionStore.can(PermissionsBits.MOVE_MEMBERS, channel);
        })
        .map(({ userId }) => userId);
}

function getLeft(run: Run, guildId: string) {
    return getOthersInVoice(guildId).filter(userId => !run.handled.has(VoiceStateStore.getVoiceState(guildId, userId)!));
}

function stopRun(run: Run, problem?: string) {
    run.stopped = true;
    run.problem = problem;
    run.wake?.();
}

async function pause(run: Run, milliseconds: number) {
    const until = Date.now() + milliseconds;
    await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, milliseconds);
        run.wake = () => {
            clearTimeout(timer);
            resolve();
        };
    });
    // The computer was asleep, and by now other people may be in the calls
    if (Date.now() - until > LONGEST_BREAK_MS) stopRun(run);
}

async function waitForTurn(run: Run) {
    const milliseconds = run.nextAt - Date.now();
    if (milliseconds > LONGEST_BREAK_MS) return stopRun(run, t("Discord wants a longer break"));

    if (milliseconds > 1000 && !run.toldAboutLimit) {
        run.toldAboutLimit = true;
        showToast(t("Discord limits how fast this goes. Right-click the server to see how many are left or to stop."));
    }
    if (milliseconds > 0) await pause(run, milliseconds);
    if (UserStore.getCurrentUser()?.id !== run.accountId) stopRun(run);
}

function getBreakSeconds({ status, headers, body }: Answer) {
    if (status === 429) return Number(body?.retry_after ?? headers?.["retry-after"]) || 5;
    return Number(headers?.["x-ratelimit-remaining"]) === 0 ? Number(headers?.["x-ratelimit-reset-after"]) || 0 : 0;
}

async function disconnect(guildId: string, userId: string): Promise<Result> {
    const state = VoiceStateStore.getVoiceState(guildId, userId);
    try {
        return { userId, state, done: true, answer: await RestAPI.patch({ url: `/guilds/${guildId}/members/${userId}`, body: { channel_id: null }, retries: 0 }) };
    } catch (error) {
        return { userId, state, done: false, answer: error as Answer };
    }
}

/** Learns from the answers how fast Discord lets this go. Returns whoever has to be tried again. */
function takeStock(run: Run, results: Result[]) {
    const tooFast = results.filter(({ answer }) => answer?.status === 429);
    const refused = results.filter(({ done, answer }) => !done && answer?.status !== 429 && answer?.body?.code !== NOT_IN_VOICE);
    const disconnected = results.filter(({ done }) => done);

    for (const { state, answer } of results) if (state && answer?.status !== 429) run.handled.add(state);
    for (const { userId } of disconnected) {
        run.disconnected.add(userId);
        run.refused.delete(userId);
    }
    for (const { userId, answer } of refused) {
        logger.error(`Could not disconnect ${userId}`, answer);
        run.refused.add(userId);
        run.reason = answer?.body?.message ?? t("Discord doesn't answer");
    }
    run.refusedInARow = disconnected.length ? 0 : run.refusedInARow + refused.length;
    if (run.refusedInARow >= MAX_REFUSED_IN_A_ROW) stopRun(run, run.reason);

    run.taken += results.length - tooFast.length;
    const left = Math.min(...results.map(({ answer }) => Number(answer?.headers?.["x-ratelimit-remaining"] ?? Infinity)));
    if (tooFast.length) run.limit = run.taken || run.limit;
    else if (left !== Infinity) run.limit = run.taken + left;
    else if (run.taken > run.limit) run.limit = run.taken * 2;

    const seconds = Math.max(...results.map(({ answer }) => getBreakSeconds(answer ?? {})));
    if (seconds > 0) {
        run.nextAt = Date.now() + seconds * 1000 + BREAK_MARGIN_MS;
        run.taken = 0;
    }
    return tooFast.map(({ userId }) => userId);
}

async function emptyVoiceChannels(run: Run, guildId: string) {
    let waiting = getLeft(run, guildId);

    while (waiting.length && !run.stopped) {
        await waitForTurn(run);
        if (run.stopped) return;

        waiting = waiting.filter(userId => VoiceStateStore.getVoiceState(guildId, userId)?.channelId);
        const group = waiting.splice(0, Math.min(AT_ONCE, Math.max(1, run.limit - run.taken)));
        if (group.length) waiting.unshift(...takeStock(run, await Promise.all(group.map(userId => disconnect(guildId, userId)))));
    }
}

function report({ disconnected, refused, reason, stopped, problem = disconnected.size ? undefined : reason }: Run) {
    const numbers = { count: disconnected.size, refused: refused.size };

    if (problem) showToast(`${t("Stopped. Disconnected: {count}", numbers)} (${problem})`, Toasts.Type.FAILURE);
    else if (stopped) showToast(t("Stopped. Disconnected: {count}", numbers));
    else if (refused.size) showToast(t("Disconnected: {count}, not possible: {refused}", numbers));
    else showToast(t("Disconnected: {count}", numbers), Toasts.Type.SUCCESS);
}

async function disconnectEveryone(guildId: string) {
    if (runs.has(guildId)) return;

    const run: Run = {
        accountId: UserStore.getCurrentUser().id,
        disconnected: new Set(),
        refused: new Set(),
        handled: new WeakSet(),
        refusedInARow: 0,
        taken: 0,
        limit: AT_ONCE,
        nextAt: 0,
        toldAboutLimit: false,
        stopped: false
    };
    runs.set(guildId, run);

    try {
        await emptyVoiceChannels(run, guildId);
        // Once more for everyone who joined in the meantime or came right back
        if (!run.stopped) await pause(run, SECOND_ROUND_AFTER_MS);
        await emptyVoiceChannels(run, guildId);
    } finally {
        runs.delete(guildId);
    }
    report(run);
}

function askFirst(guild: Guild, count: number) {
    Alerts.show({
        title: t("Disconnect everyone from voice?"),
        body: t("This removes everyone except you from the voice channels in {server}. Connected right now: {count}", { server: guild.name, count }),
        confirmText: t("Disconnect"),
        confirmVariant: "critical-primary",
        cancelText: t("Cancel"),
        onConfirm: () => { disconnectEveryone(guild.id); }
    });
}

const GuildContext: NavContextMenuPatchCallback = (children, { guild }: { guild?: Guild; }) => {
    if (!guild) return;

    const run = runs.get(guild.id);
    const count = (run ? getLeft(run, guild.id) : getOthersInVoice(guild.id)).length;
    if (!run && !count && !PermissionStore.can(PermissionsBits.MOVE_MEMBERS, guild)) return;

    children.splice(-1, 0,
        <Menu.MenuGroup key="disconnect-all-voice-group">
            {run
                ? <Menu.MenuItem
                    id="disconnect-all-voice-stop"
                    label={t("Stop disconnecting ({count} left)", { count })}
                    action={() => stopRun(run)}
                />
                : <Menu.MenuItem
                    id="disconnect-all-voice"
                    label="Disconnect All Voice"
                    color="danger"
                    disabled={!count}
                    action={() => askFirst(guild, count)}
                />}
        </Menu.MenuGroup>
    );
};

export default definePlugin({
    name: "DisconnectAllVoice",
    enabledByDefault: true,
    description: "Right-click a server and choose Disconnect All Voice to remove everyone from its voice channels at once. You need the permission to move members.",
    tags: ["Servers", "Voice"],
    authors: [{ name: "Moggcord", id: 0n }],

    contextMenus: {
        "guild-context": GuildContext
    },

    stop() {
        runs.forEach(run => stopRun(run));
    }
});

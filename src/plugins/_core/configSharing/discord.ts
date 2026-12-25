/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { openInviteModal } from "@utils/discord";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import type { Channel, MessageAttachment } from "@vencord/discord-types";
import { ChannelFlags, CloudUploadPlatform } from "@vencord/discord-types/enums";
import {
    Alerts,
    ChannelRouter,
    ChannelStore,
    closeAllModals,
    CloudUploader,
    Constants,
    FluxDispatcher,
    GuildStore,
    PermissionsBits,
    PermissionStore,
    RestAPI,
    showToast,
    Toasts
} from "@webpack/common";

import { CONFIG_FILE_NAME, type ConfigDraft, configFile, configPost, configText, MAX_CONFIG_SIZE } from "./format";

const logger = new Logger("ConfigSharing");
const MOGGCORD_GUILD_ID = "1508856416138694686";
const MOGGCORD_INVITE = "moggcord";
const CONFIGS_CHANNEL_ID = "1582505250156445747";
const PC_TAG = /\b(?:pc|desktop|computer)\b/i;
const DISCORD_FILE = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/(?:ephemeral-)?attachments\//;
const LOAD_TIMEOUT = 15_000;
const ARCHIVE_AFTER_MINUTES = 3 * 24 * 60;
const TOO_MANY_REQUESTS = 429;

export interface ConfigMessage {
    content: string;
    file?: string;
    settingsLeftOut: boolean;
}

export function openChannel(channelId: string) {
    closeAllModals();
    FluxDispatcher.dispatch({ type: "LAYER_POP_ALL" });
    ChannelRouter.transitionToChannel(channelId);
}

function askToJoin(body: string) {
    Alerts.show({
        title: t("Join the Moggcord server first"),
        body,
        confirmText: t("Join the server"),
        cancelText: t("Cancel"),
        onConfirm: () => openInviteModal(MOGGCORD_INVITE).catch(err => {
            logger.error("Couldn't open the invite", err);
            window.open(`https://discord.gg/${MOGGCORD_INVITE}`, "_blank");
        })
    });
}

export function findConfigsChannel(toPost: boolean) {
    if (!GuildStore.getGuild(MOGGCORD_GUILD_ID)) {
        askToJoin(toPost
            ? t("Shares are posted in the Moggcord server. Join it, then share again.")
            : t("Configs are shared in the Moggcord server. Join it, then try again."));
        return;
    }

    const channel = ChannelStore.getChannel(CONFIGS_CHANNEL_ID);
    if (!channel || !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel)) {
        showToast(t("You can't open #configs yet. The Moggcord server may want you to finish joining first."), Toasts.Type.FAILURE);
        return;
    }

    if (toPost && !PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel)) {
        showToast(t("You can't post in #{channel}", { channel: channel.name }), Toasts.Type.FAILURE);
        return;
    }

    return channel;
}

export function openConfigs() {
    const channel = findConfigsChannel(false);
    if (channel) openChannel(channel.id);
}

export function writeMessage(draft: ConfigDraft, channel: Channel): ConfigMessage {
    if (PermissionStore.can(PermissionsBits.ATTACH_FILES, channel)) return { content: configPost(draft), file: configFile(draft), settingsLeftOut: false };

    const { text, settingsLeftOut } = configText(draft);
    return { content: text, settingsLeftOut };
}

function uploadFile(channelId: string, content: string) {
    return new Promise<{ id: string; filename: string; uploaded_filename: string; }>((resolve, reject) => {
        const file = new File([content], CONFIG_FILE_NAME, { type: "application/json" });
        const upload = new CloudUploader({ file, platform: CloudUploadPlatform.WEB }, channelId);

        upload.on("complete", () => resolve({ id: "0", filename: upload.filename, uploaded_filename: upload.uploadedFilename }));
        upload.on("error", () => reject(new Error(t("The file couldn't be uploaded. Check your connection, then try again."))));
        upload.upload();
    });
}

function getTags({ availableTags, flags }: Channel) {
    const tags = availableTags?.filter(tag => !tag.moderated) ?? [];
    const tag = tags.find(({ name }) => PC_TAG.test(name)) ?? (flags & ChannelFlags.REQUIRE_TAG ? tags[0] : undefined);
    return tag ? [tag.id] : [];
}

export async function postConfig(channel: Channel, name: string, { content, file }: ConfigMessage) {
    const message = {
        content,
        attachments: file ? [await uploadFile(channel.id, file)] : [],
        allowed_mentions: { parse: [] }
    };

    if (!channel.isForumLikeChannel()) return RestAPI.post({ url: Constants.Endpoints.MESSAGES(channel.id), body: message });

    return RestAPI.post({
        url: `/channels/${channel.id}/threads`,
        query: { use_nested_fields: true },
        body: {
            name,
            auto_archive_duration: channel.defaultAutoArchiveDuration ?? ARCHIVE_AFTER_MINUTES,
            applied_tags: getTags(channel),
            message
        }
    });
}

export function describePostError(err: { status?: number; body?: { message?: string; retry_after?: number; }; message?: string; }, channel: string) {
    const seconds = Math.ceil(err.body?.retry_after ?? 0);
    if (err.status === TOO_MANY_REQUESTS && seconds) {
        return seconds > 90
            ? t("You can post in #{channel} again in {count} minutes.", { channel, count: Math.ceil(seconds / 60) })
            : t("You can post in #{channel} again in {count} seconds.", { channel, count: seconds });
    }

    return t("Couldn't share your config: {error}", { error: err.body?.message ?? err.message ?? String(err.status) });
}

const fetchFile = (url: string) => fetch(url, { signal: AbortSignal.timeout(LOAD_TIMEOUT) });

async function refreshLink(url: string): Promise<string> {
    const { body } = await RestAPI.post({ url: "/attachments/refresh-urls", body: { attachment_urls: [url] } });
    const { refreshed } = body.refreshed_urls[0];
    if (!DISCORD_FILE.test(refreshed)) throw new Error("Discord gave no new link");
    return refreshed;
}

export async function loadConfigFile({ url, size }: MessageAttachment) {
    if (!DISCORD_FILE.test(url) || size > MAX_CONFIG_SIZE) throw new Error(t("This isn't a Moggcord config"));

    try {
        let response = await fetchFile(url);
        if (!response.ok) response = await fetchFile(await refreshLink(url));
        if (response.ok) return await response.text();
    } catch (err) {
        logger.error("Couldn't load a shared config", err);
    }

    throw new Error(t("The config couldn't be loaded. Check your connection, then try again."));
}

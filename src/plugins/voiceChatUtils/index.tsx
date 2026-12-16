/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Devs, EquicordDevs } from "@utils/constants";
import { insertTextIntoChatInputBox } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { pluralise, sleep } from "@utils/misc";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import type { Channel, Guild } from "@vencord/discord-types";
import { Alerts, ChannelStore, GuildChannelStore, Menu, PermissionsBits, PermissionStore, React, RestAPI, UserStore, VoiceStateStore } from "@webpack/common";

const logger = new Logger("VoiceChatUtilities");

async function patchUsers(guildId: string, userIds: string[], body: Record<string, any>) {
    for (const [index, userId] of userIds.entries()) {
        await RestAPI.patch({ url: `/guilds/${guildId}/members/${userId}`, body })
            .catch(error => logger.error(`Could not update ${userId}`, error));

        if ((index + 1) % settings.store.waitAfter === 0) await sleep(settings.store.waitSeconds * 1000);
    }
}

function sendPatch(channel: Channel, body: Record<string, any>, bypass = false) {
    const myId = UserStore.getCurrentUser().id;
    const userIds = Object.values(VoiceStateStore.getVoiceStatesForChannel(channel.id))
        .map(({ userId }) => userId)
        .filter(userId => bypass || userId !== myId);

    patchUsers(channel.guild_id, userIds, body);
}

function getMovableVoiceUsers(guild: Guild) {
    const myId = UserStore.getCurrentUser().id;

    return Object.values(VoiceStateStore.getVoiceStates(guild.id))
        .filter(({ userId, channelId }) => {
            const channel = channelId ? ChannelStore.getChannel(channelId) : null;
            return userId !== myId && channel != null && PermissionStore.can(PermissionsBits.MOVE_MEMBERS, channel);
        })
        .map(({ userId }) => userId);
}

function mentionVoiceUsers(channel: Channel) {
    const currentUserId = UserStore.getCurrentUser()?.id;
    const mentions = Object.values(VoiceStateStore.getVoiceStatesForChannel(channel.id))
        .map(state => state.userId)
        .filter((userId, index, arr) => userId && userId !== currentUserId && arr.indexOf(userId) === index)
        .map(userId => `<@${userId}>`);

    if (mentions.length === 0) return;
    insertTextIntoChatInputBox(`${mentions.join(" ")} `);
}

interface VoiceChannelContextProps {
    channel: Channel;
}

const VoiceChannelContext: NavContextMenuPatchCallback = (children, { channel }: VoiceChannelContextProps) => {
    // only for voice and stage channels
    if (!channel || (channel.type !== 2 && channel.type !== 13)) return;
    const userCount = Object.keys(VoiceStateStore.getVoiceStatesForChannel(channel.id)).length;
    if (userCount === 0) return;

    const guildChannels: { VOCAL: { channel: Channel, comparator: number; }[]; } = GuildChannelStore.getChannels(channel.guild_id);
    const voiceChannels = guildChannels.VOCAL.map(({ channel }) => channel).filter(({ id }) => id !== channel.id);

    children.splice(
        -1,
        0,
        <Menu.MenuItem
            label="Voice Tools"
            key="voice-tools"
            id="voice-tools"
        >
            <Menu.MenuItem
                key="voice-tools-mention-all"
                id="voice-tools-mention-all"
                label="Mention all Users"
                action={() => mentionVoiceUsers(channel)}
            />

            <Menu.MenuItem
                key="voice-tools-disconnect-all"
                id="voice-tools-disconnect-all"
                label="Disconnect all"
                action={() => sendPatch(channel, {
                    channel_id: null,
                })}
            />

            <Menu.MenuItem
                key="voice-tools-mute-all"
                id="voice-tools-mute-all"
                label="Mute all"
                action={() => sendPatch(channel, {
                    mute: true,
                })}
            />

            <Menu.MenuItem
                key="voice-tools-unmute-all"
                id="voice-tools-unmute-all"
                label="Unmute all"
                action={() => sendPatch(channel, {
                    mute: false,
                })}
            />

            <Menu.MenuItem
                key="voice-tools-deafen-all"
                id="voice-tools-deafen-all"
                label="Deafen all"
                action={() => sendPatch(channel, {
                    deaf: true,
                })}
            />

            <Menu.MenuItem
                key="voice-tools-undeafen-all"
                id="voice-tools-undeafen-all"
                label="Undeafen all"
                action={() => sendPatch(channel, {
                    deaf: false,
                })}
            />

            <Menu.MenuItem
                label="Move all"
                key="voice-tools-move-all"
                id="voice-tools-move-all"
            >
                {voiceChannels.map(voiceChannel => {
                    return (
                        <Menu.MenuItem
                            key={voiceChannel.id}
                            id={voiceChannel.id}
                            label={voiceChannel.name}
                            action={() => sendPatch(channel, {
                                channel_id: voiceChannel.id,
                            }, true)}
                        />
                    );
                })}

            </Menu.MenuItem>
        </Menu.MenuItem>
    );
};

const GuildContext: NavContextMenuPatchCallback = (children, { guild }: { guild?: Guild; }) => {
    if (!guild) return;
    const userCount = getMovableVoiceUsers(guild).length;
    if (!userCount) return;

    children.push(
        <Menu.MenuItem
            id="voice-tools-disconnect-guild"
            label="Disconnect all users"
            color="danger"
            action={() => Alerts.show({
                title: "Disconnect all users?",
                body: `This disconnects ${pluralise(userCount, "user")} from every voice channel in ${guild.name} that you can move members in.`,
                confirmText: "Disconnect",
                cancelText: "Cancel",
                onConfirm: () => patchUsers(guild.id, getMovableVoiceUsers(guild), { channel_id: null })
            })}
        />
    );
};

const settings = definePluginSettings({
    waitAfter: {
        type: OptionType.SLIDER,
        description: "Amount of API actions to perform before waiting (to avoid rate limits)",
        default: 5,
        markers: makeRange(1, 20),
    },
    waitSeconds: {
        type: OptionType.SLIDER,
        description: "Time to wait between each action (in seconds)",
        default: 2,
        markers: makeRange(1, 10, .5),
    }
});

export default definePlugin({
    name: "VoiceChatUtilities",
    description: "This plugin allows you to perform multiple actions on an entire channel (move, mute, disconnect, etc.) or disconnect everyone in a server's voice channels (originally by dutake)",
    tags: ["Chat", "Servers", "Voice"],
    authors: [Devs.D3SOX, EquicordDevs.nickwoah],

    settings,

    contextMenus: {
        "channel-context": VoiceChannelContext,
        "guild-context": GuildContext
    },
});

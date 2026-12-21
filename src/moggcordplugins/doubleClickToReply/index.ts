/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { willEdit } from "@moggcordplugins/doubleClickToEdit";
import { clickActionsTakeIt, isDoubleClick, modifierOptions } from "@moggcordplugins/doubleClickToEdit/doubleClick";
import NoReplyMentionPlugin from "@plugins/noReplyMention";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, Message } from "@vencord/discord-types";
import { MessageFlags } from "@vencord/discord-types/enums";
import { AuthenticationStore, ComponentDispatch, FluxDispatcher, MessageTypeSets, PermissionsBits, PermissionStore } from "@webpack/common";

const settings = definePluginSettings({
    modifier: {
        type: OptionType.SELECT,
        description: "Key to hold while double-clicking",
        options: modifierOptions,
    },
    mention: {
        type: OptionType.BOOLEAN,
        description: "Mention the author in the reply. Holding Shift does the opposite, as on Discord's reply button.",
        default: true,
    },
    ownMessages: {
        type: OptionType.BOOLEAN,
        description: "Reply to your own messages too. With DoubleClickToEdit on, double-clicking your own message edits it instead.",
        default: true,
    },
});

const canReply = (msg: Message) =>
    MessageTypeSets.REPLYABLE.has(msg.type) && msg.state === "SENT" && !msg.deleted && !msg.hasFlag(MessageFlags.EPHEMERAL);

const canSend = (channel: Channel) =>
    !channel.guild_id || PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel);

export default definePlugin({
    name: "DoubleClickToReply",
    description: "Double-click a message to reply to it.",
    tags: ["Chat", "Shortcuts"],
    authors: [{ name: "Moggcord contributors", id: 0n }],
    settings,

    onMessageClick(msg, channel, event) {
        const { modifier, mention, ownMessages } = settings.store;
        if (!isDoubleClick(event, modifier) || !canReply(msg) || !canSend(channel)) return;

        const own = msg.author.id === AuthenticationStore.getId();
        if (own && (!ownMessages || isPluginEnabled("DoubleClickToEdit") && willEdit(msg, channel, event))) return;
        if (clickActionsTakeIt(event, channel, own)) return;

        // Shift flips the mention, unless Shift is what the double-click needs
        const shift = event.shiftKey && modifier !== "SHIFT";
        const shouldMention = isPluginEnabled(NoReplyMentionPlugin.name)
            ? NoReplyMentionPlugin.shouldMention(msg, shift)
            : !own && mention !== shift;

        FluxDispatcher.dispatch({
            type: "CREATE_PENDING_REPLY",
            channel,
            message: msg,
            shouldMention,
            showMentionToggle: !channel.isPrivate() && !own,
        });
        ComponentDispatch.dispatch("FOCUS_CHANNEL_TEXT_AREA", { channelId: channel.id });
        // The double-click selected a word, which isn't wanted here
        window.getSelection()?.removeAllRanges();
        event.preventDefault();
    },
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, Message } from "@vencord/discord-types";
import { MessageFlags, MessageType } from "@vencord/discord-types/enums";
import { AuthenticationStore, EditMessageStore, MessageActions } from "@webpack/common";

import { clickActionsTakeIt, isDoubleClick, modifierOptions } from "./doubleClick";

const settings = definePluginSettings({
    modifier: {
        type: OptionType.SELECT,
        description: "Key to hold while double-clicking",
        options: modifierOptions,
    },
});

// What Discord lets you edit: your own sent text messages, not voice messages, polls or forwards
function canEdit(msg: Message) {
    return msg.author?.id === AuthenticationStore.getId()
        && (msg.type === MessageType.DEFAULT || msg.type === MessageType.REPLY)
        && msg.state === "SENT" && !msg.deleted
        && !msg.hasFlag(MessageFlags.IS_VOICE_MESSAGE) && !msg.hasFlag(MessageFlags.EPHEMERAL)
        && !msg.poll && !msg.messageSnapshots?.length;
}

/** Whether this click starts editing the message */
export function willEdit(msg: Message, channel: Channel, event: MouseEvent) {
    return isDoubleClick(event, settings.store.modifier) && canEdit(msg)
        && !EditMessageStore.isEditing(channel.id, msg.id) && !clickActionsTakeIt(event, channel, true);
}

export default definePlugin({
    name: "DoubleClickToEdit",
    description: "Double-click one of your messages to edit it.",
    tags: ["Chat", "Shortcuts"],
    authors: [{ name: "Moggcord contributors", id: 0n }],
    settings,

    onMessageClick(msg, channel, event) {
        if (!willEdit(msg, channel, event)) return;
        MessageActions.startEditMessage(channel.id, msg.id, msg.content);
        event.preventDefault();
    },
});

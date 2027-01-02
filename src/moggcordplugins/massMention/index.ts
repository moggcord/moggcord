/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { definePluginSettings } from "@api/Settings";
import { sendMessage } from "@utils/discord";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import type { Channel } from "@vencord/discord-types";
import { ChannelStore, GuildMemberStore, PermissionsBits, PermissionStore, UserStore } from "@webpack/common";

const MAX_PER_MESSAGE = 50;

const logger = new Logger("MassMention");

const settings = definePluginSettings({
    delaySeconds: {
        type: OptionType.SLIDER,
        description: "Seconds between two messages",
        markers: makeRange(5, 30, 5),
        default: 5,
        stickToMarkers: false
    },
    excludeBots: {
        type: OptionType.BOOLEAN,
        description: "Leave bots out",
        default: true
    }
});

let currentRun: symbol | undefined;

const mayMentionEveryone = (channel: Channel) => PermissionStore.can(PermissionsBits.MENTION_EVERYONE, channel);

async function mentionMembers(channelId: string, userIds: string[], perMessage: number) {
    const run = currentRun = Symbol();
    const myId = UserStore.getCurrentUser().id;
    let mentioned = 0;

    while (mentioned < userIds.length) {
        const channel = ChannelStore.getChannel(channelId);
        if (run !== currentRun || UserStore.getCurrentUser()?.id !== myId || !channel || !mayMentionEveryone(channel)) break;

        const batch = userIds.slice(mentioned, mentioned + perMessage);
        try {
            await sendMessage(channelId, { content: batch.map(id => `<@${id}>`).join(" ") });
        } catch (error) {
            logger.error("Discord refused a message", error);
            break;
        }

        mentioned += batch.length;
        if (mentioned < userIds.length) await sleep(settings.store.delaySeconds * 1000);
    }

    if (run === currentRun) currentRun = undefined;
    sendBotMessage(channelId, { content: t("Mentioned {count} of {total} people.", { count: mentioned, total: userIds.length }) });
}

export default definePlugin({
    name: "MassMention",
    description: "Mentions the members of a server one group after another with /massmention. It works where you are allowed to use @everyone. Discord can ban accounts for spam, so use it at your own risk.",
    tags: ["Utility", "Chat"],
    authors: [{ name: "irritably", id: 928787166916640838n }],
    dependencies: ["CommandsAPI"],
    settings,

    commands: [
        {
            name: "massmention",
            description: "Mention the members of this server one group after another",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "mentions_per_message",
                    description: "How many people to mention per message (1 to 50)",
                    type: ApplicationCommandOptionType.INTEGER,
                    required: true
                },
                {
                    name: "total_mentions",
                    description: "How many people to mention in total (leave empty for everyone Discord has loaded)",
                    type: ApplicationCommandOptionType.INTEGER,
                    required: false
                }
            ],
            execute(opts, { channel }) {
                const reply = (content: string) => void sendBotMessage(channel.id, { content });

                if (!channel.guild_id) return reply(t("This only works in a server."));
                if (!mayMentionEveryone(channel)) return reply(t("You need the permission to mention @everyone in this channel."));
                if (currentRun) return reply(t("It is already running. Stop it with /massmention-stop."));

                const perMessage = Math.min(MAX_PER_MESSAGE, Math.max(1, Number(findOption(opts, "mentions_per_message", 10))));
                const total = Number(findOption(opts, "total_mentions", 0)) || Infinity;
                const myId = UserStore.getCurrentUser().id;
                const userIds = GuildMemberStore.getMemberIds(channel.guild_id)
                    .filter(id => id !== myId && !(settings.store.excludeBots && UserStore.getUser(id)?.bot))
                    .slice(0, Math.max(1, total));

                if (!userIds.length) return reply(t("Discord hasn't loaded any members of this server yet."));

                reply(t("Mentioning {count} people. Stop it with /massmention-stop.", { count: userIds.length }));
                mentionMembers(channel.id, userIds, perMessage);
            }
        },
        {
            name: "massmention-stop",
            description: "Stop /massmention",
            inputType: ApplicationCommandInputType.BUILT_IN,
            execute(_, { channel }) {
                sendBotMessage(channel.id, { content: currentRun ? t("Stopped.") : t("It isn't running.") });
                currentRun = undefined;
            }
        }
    ],

    stop() {
        currentRun = undefined;
    }
});

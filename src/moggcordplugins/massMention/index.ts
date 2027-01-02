/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { definePluginSettings } from "@api/Settings";
import { sendMessage } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { GuildMemberStore, PermissionsBits, PermissionStore, UserStore } from "@webpack/common";

const MAX_PER_MESSAGE = 50;
const logger = new Logger("MassMention");

const settings = definePluginSettings({
    delayBetweenMessages: {
        type: OptionType.NUMBER,
        description: "Delay in milliseconds between each mention message.",
        default: 5000
    }
});

let running = false;
let runToken = 0;

function stopRun() {
    running = false;
    runToken++;
}

export default definePlugin({
    name: "MassMention",
    description: "Mention many members of a server in batches.",
    authors: [{ name: "Moggcord", id: 0n }],
    settings,
    dependencies: ["CommandsAPI"],

    commands: [
        {
            name: "massmention",
            description: "Mention users in batches.",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "mentions_per_message",
                    description: "How many users to mention per message, up to 50.",
                    type: ApplicationCommandOptionType.INTEGER,
                    required: true
                },
                {
                    name: "total_mentions",
                    description: "How many users in total; leave empty for everyone.",
                    type: ApplicationCommandOptionType.INTEGER,
                    required: false
                }
            ],
            execute: async (options, { channel }) => {
                if (running) return;
                if (!channel?.guild_id) return;
                if (!PermissionStore.can(PermissionsBits.MENTION_EVERYONE, channel)) return;

                const selfId = UserStore.getCurrentUser().id;
                const perMessage = Math.min(findOption(options, "mentions_per_message", 10), MAX_PER_MESSAGE);
                const memberIds = GuildMemberStore.getMemberIds(channel.guild_id);
                const eligible = memberIds.filter(id => id !== selfId && !UserStore.getUser(id)?.bot);
                const totalRequested = findOption(options, "total_mentions", eligible.length);
                const targets = eligible.slice(0, Math.min(totalRequested, eligible.length));

                running = true;
                const myRun = ++runToken;
                let sent = 0;

                try {
                    for (let i = 0; i < targets.length; i += perMessage) {
                        if (myRun !== runToken) return;
                        if (UserStore.getCurrentUser().id !== selfId) return;
                        if (!PermissionStore.can(PermissionsBits.MENTION_EVERYONE, channel)) return;

                        const batch = targets.slice(i, i + perMessage);
                        const content = batch.map(id => `<@${id}>`).join(" ");
                        try {
                            await sendMessage(channel.id, { content });
                        } catch (error) {
                            logger.error(error);
                            return;
                        }
                        sent += batch.length;

                        if (i + perMessage < targets.length) {
                            await sleep(settings.store.delayBetweenMessages);
                        }
                    }
                } finally {
                    if (myRun === runToken) running = false;
                    sendBotMessage(channel.id, { content: `Mentioned ${sent} of ${targets.length} people.` });
                }
            }
        },
        {
            name: "massmentionstop",
            description: "Stop a running mass mention.",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [],
            execute: () => {
                stopRun();
            }
        }
    ],

    stop() {
        stopRun();
    }
});

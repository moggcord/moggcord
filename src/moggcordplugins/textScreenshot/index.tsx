/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import definePlugin from "@utils/types";
import { DraftType, UploadHandler, UserStore } from "@webpack/common";

import { createTextScreenshot } from "./utils";

export default definePlugin({
    name: "TextScreenshot",
    description: "/txtss sends your text as a picture of a Discord message with your profile.",
    tags: ["Commands", "Fun"],
    authors: [{ name: "rootpoi", id: 0n }, { name: "kraethis", id: 0n }],

    commands: [
        {
            name: "txtss",
            description: "Send your text as a picture of a Discord message",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "text",
                    description: "The text to screenshot",
                    type: ApplicationCommandOptionType.STRING,
                    required: true,
                }
            ],
            execute: async (opts, ctx) => {
                const text = findOption(opts, "text", "");
                if (!text) {
                    sendBotMessage(ctx.channel.id, { content: "Please provide some text." });
                    return;
                }

                try {
                    const user = UserStore.getCurrentUser();
                    const blob = await createTextScreenshot(text, user);
                    const file = new File([blob], "text-screenshot.png", { type: "image/png" });
                    setTimeout(() => UploadHandler.promptToUpload([file], ctx.channel, DraftType.ChannelMessage), 10);
                } catch (e) {
                    sendBotMessage(ctx.channel.id, { content: `Failed to create screenshot: ${e}` });
                }
            },
        }
    ]
});

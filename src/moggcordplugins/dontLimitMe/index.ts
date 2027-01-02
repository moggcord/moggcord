/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import definePlugin from "@utils/types";

export default definePlugin({
    name: "DontLimitMe",
    description: "Lets you send as many messages in a row as you like, without Discord telling you to slow down. Discord can ban accounts for spam, so use it at your own risk.",
    tags: ["Utility", "Chat"],
    authors: [{ name: "Death", id: 1003477997728313405n }],

    patches: [
        {
            find: "cancelQueueMetricTimers",
            replacement: {
                match: /this\.maxSize=\i(?=[,}])/,
                replace: "this.maxSize=Infinity"
            }
        }
    ]
});

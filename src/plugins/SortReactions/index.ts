/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * Copyright (c) 2024 HAHALOSAH. All rights reserved.
 */

import definePlugin from "@utils/types";

export default definePlugin({
    name: "SortReactions",
    description: "Sorts reactions by count in chat.",
    tags: ["Reactions", "Utility"],
    authors: [{ name: "rootpoi", id: 0n }, { name: "kraethis", id: 0n }, { name: "ewlle", id: 0n }],
    patches: [
        {
            find: "visibleReactionsCount:",
            replacement: [
                {
                    match: /\{reactions:(\i),(?=message:\i,readOnly:)/,
                    replace: "{reactions:[...$1].sort((a,b)=>b.count-a.count),",
                },
            ],
        },
    ],
});

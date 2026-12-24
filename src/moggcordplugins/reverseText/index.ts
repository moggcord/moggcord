/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findOption, RequiredMessageOption } from "@api/Commands";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "ReverseText",
    description: "/reverse flips your message backwards.",
    tags: ["Commands", "Fun"],
    authors: [{ name: "rootpoi", id: 0n }, { name: "ewlle", id: 0n }],
    commands: [
        {
            name: "reverse",
            description: "Reverse your text",
            options: [RequiredMessageOption],
            execute: opts => ({
                content: [...findOption(opts, "message", "")].reverse().join("")
            })
        }
    ]
});

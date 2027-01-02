/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    starred: {
        type: OptionType.CUSTOM,
        description: "Starred plugins",
        default: [] as string[],
        hidden: true
    }
});

export default definePlugin({
    name: "PluginStars",
    description: "Star your favourite plugins to pin them to the top of the plugin list.",
    tags: ["Utility"],
    searchTerms: ["pin", "favorite", "favourite", "star", "sort", "plugins"],
    authors: [{ name: "nightwielder23", id: 717165925232672830n }],
    settings,

    isStarred: (name: string) => settings.store.starred.includes(name),

    toggleStar(name: string) {
        const { starred } = settings.store;
        settings.store.starred = starred.includes(name) ? starred.filter(other => other !== name) : [...starred, name];
    }
});

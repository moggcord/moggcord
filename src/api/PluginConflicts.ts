/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";

const CONFLICT_PAIRS = [
    ["ChannelTabs", "RecentChannelSwitcher"],
    ["CustomTimestamps", "RealtimeTimestamps"],
    ["ID Translater", "TextReplace"]
];

export function getEnabledConflicts(pluginName: string) {
    return CONFLICT_PAIRS
        .filter(pair => pair.includes(pluginName))
        .flat()
        .filter(name => name !== pluginName && isPluginEnabled(name));
}

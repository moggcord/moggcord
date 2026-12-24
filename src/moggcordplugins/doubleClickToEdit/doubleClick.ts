/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { settings as clickActions } from "@plugins/messageClickActions";
import type { Channel } from "@vencord/discord-types";

export const modifierOptions = [
    { label: "None", value: "NONE", default: true },
    { label: "Shift", value: "SHIFT" },
    { label: "Ctrl", value: "CTRL" },
    { label: "Alt", value: "ALT" },
];

// Double-clicking a link, a button, a mention or a text box keeps doing what it does there
const INTERACTIVE = "a, button, input, textarea, select, video, audio, [role=button], [role=link], [role=textbox], [contenteditable=true]";

function held(event: MouseEvent, modifier?: string) {
    switch (modifier) {
        case "SHIFT": return event.shiftKey;
        case "CTRL": return event.ctrlKey || event.metaKey;
        case "ALT": return event.altKey;
        // Shift stays free with no modifier, it decides whether a reply mentions
        default: return !event.ctrlKey && !event.metaKey && !event.altKey;
    }
}

/** Whether a click on a message is a double-click with the modifier, outside anything clickable in it */
export function isDoubleClick(event: MouseEvent, modifier: string) {
    if (event.detail !== 2 || event.button !== 0 || !held(event, modifier)) return false;
    const target = event.target as Node | null;
    const element = target?.nodeType === Node.TEXT_NODE ? target.parentElement : target as Element | null;
    return !element?.closest?.(INTERACTIVE);
}

/** MessageClickActions has double-click actions of its own; one it does is left to it rather than done twice */
export function clickActionsTakeIt(event: MouseEvent, channel: Channel, own: boolean) {
    if (!isPluginEnabled("MessageClickActions")) return false;
    const s = clickActions.store;
    if (s.disableInDms && channel.isDM() || s.disableInSystemDms && channel.isSystemDM()) return false;
    if ((own ? s.doubleClickAction : s.doubleClickOthersAction) === "NONE") return false;
    return s.doubleClickModifier === "NONE" || held(event, s.doubleClickModifier);
}

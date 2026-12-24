/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isStealthModeEnabled, syncStealthBodyClass, toggleStealthMode } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

import style from "./style.css?managed";

export { toggleStealthMode as doToggle };

export function isStealthEnabled(): boolean {
    return isStealthModeEnabled();
}

const settings = definePluginSettings({
    f8Shortcut: {
        type: OptionType.BOOLEAN,
        description: "Also hide and show everything with the F8 key",
        default: false
    }
});

function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "F8" || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || !settings.store.f8Shortcut) return;

    event.preventDefault();
    toggleStealthMode();
}

export default definePlugin({
    name: "StealthMode",
    enabledByDefault: true,
    description: "Hides all plugin buttons without disabling them. Shortcut: Ctrl+Shift+H. The toggle is in Moggcord Settings.",
    authors: [{ name: "Moggcord", id: 0n }],
    required: true,
    managedStyle: style,
    settings,

    start() {
        syncStealthBodyClass();
        document.addEventListener("keydown", onKeyDown);
    },

    stop() {
        document.body.classList.remove("moggcord-stealth");
        document.removeEventListener("keydown", onKeyDown);
    },
});

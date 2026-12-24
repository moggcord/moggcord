/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { managedStyleRootNode } from "@api/Styles";
import { ColorPaletteIcon } from "@components/Icons";
import SettingsPlugin from "@plugins/_core/settings";
import { createAndAppendStyle } from "@utils/css";
import { removeFromArray } from "@utils/misc";
import definePlugin, { OptionType, StartAt } from "@utils/types";

import { ColorScale, DISCORD_DESIGN, DiscordScales, generateThemeCss, isSameDesign, ThemeDesign } from "./design";
import StudioTab from "./StudioTab";

const STYLE_ID = "vc-theme-studio";

export const settings = definePluginSettings({
    design: {
        type: OptionType.CUSTOM,
        default: DISCORD_DESIGN as ThemeDesign,
        description: ""
    }
});

let style: HTMLStyleElement | undefined;
let scales: DiscordScales | undefined;

function readScale(prefix: string) {
    const computed = getComputedStyle(document.documentElement);
    const scale: ColorScale = {};

    for (let step = 1; step <= 100; step++) {
        const name = `--${prefix}-${step}-hsl`;
        const lightness = computed.getPropertyValue(name).match(/([\d.]+)%\s*$/)?.[1];
        if (lightness) scale[name] = Number(lightness);
    }

    return scale;
}

function readScales() {
    if (scales) return scales;

    const read = { neutrals: readScale("neutral"), blurples: readScale("blurple") };
    if (Object.keys(read.neutrals).length) scales = read;

    return read;
}

export const getThemeCss = (design: ThemeDesign) => generateThemeCss(design, readScales());

export function applyDesign(design: ThemeDesign) {
    if (!style && isSameDesign(design, DISCORD_DESIGN)) return;

    style ??= createAndAppendStyle(STYLE_ID, managedStyleRootNode);
    style.textContent = getThemeCss(design);
}

export function saveDesign(design: ThemeDesign) {
    settings.store.design = design;
    applyDesign(design);
}

export default definePlugin({
    name: "ThemeStudio",
    description: "Design your own Discord colors, corners and glass menus without writing any code.",
    tags: ["Appearance", "Customisation"],
    authors: [{ name: "rootpoi", id: 0n }],
    enabledByDefault: true,
    settings,

    startAt: StartAt.DOMContentLoaded,

    start() {
        SettingsPlugin.customEntries.push({
            key: "moggcord_theme_studio",
            title: "Theme Studio",
            Component: StudioTab,
            Icon: ColorPaletteIcon
        });

        applyDesign(settings.store.design);
        if (!scales) window.addEventListener("load", () => applyDesign(settings.store.design), { once: true });
    },

    stop() {
        removeFromArray(SettingsPlugin.customEntries, entry => entry.key === "moggcord_theme_studio");
        style?.remove();
        style = undefined;
    }
});

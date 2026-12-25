/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { switchPlugins } from "@api/PluginProfiles";
import { getChosenPlugins, isChoosablePlugin } from "@api/SafeMode";
import { PlainSettings, Settings } from "@api/Settings";
import { createSnapshot } from "@api/SettingsSnapshots";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import { isObject } from "@utils/misc";
import { OptionType, type PluginOptionsItem } from "@utils/types";

import Plugins, { PluginMeta } from "~plugins";

import { cleanName, type ConfigDraft, type ParsedConfig, type SharedSettings } from "./format";
import { publicSettings } from "./privacy";

const logger = new Logger("ConfigSharing");
const MAX_PLUGINS = 2000;
const PLUGIN_NAME = /^\w[\w .-]{0,39}$/;
const VERSION_NUMBER = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

export interface ConfigPlan {
    on: string[];
    off: string[];
    settings: SharedSettings;
    missing: string[];
    isFromNewer: boolean;
}

export function isShareablePlugin(name: unknown): name is string {
    return typeof name === "string" && Object.hasOwn(Plugins, name) && isChoosablePlugin(name) && !Plugins[name].hidden && !PluginMeta[name]?.userPlugin;
}

export const getOption = (plugin: string, key: string) => Plugins[plugin].options![key];

function getDefault(option: PluginOptionsItem) {
    if ("default" in option) return option.default;
    if (option.type === OptionType.SELECT) return option.options.find(choice => choice.default)?.value;
    return option.type === OptionType.BOOLEAN ? false : undefined;
}

export const getCurrentValue = (plugin: string, key: string) => PlainSettings.plugins[plugin]?.[key] ?? getDefault(getOption(plugin, key));

export function sortForPost(plugins: string[], changed: object) {
    const rank = (plugin: string) => plugin in changed ? 0 : Plugins[plugin].enabledByDefault ? 2 : 1;
    return plugins.toSorted((a, b) => rank(a) - rank(b));
}

export function draftConfig(name: string): ConfigDraft {
    const on = getChosenPlugins().filter(isShareablePlugin).sort((a, b) => a.localeCompare(b));
    if (!on.length) throw new Error(t("Turn on some plugins first"));

    const settings: SharedSettings = {};
    const changed: SharedSettings = {};
    for (const plugin of on) {
        const all = Object.entries(publicSettings(Plugins[plugin], key => getCurrentValue(plugin, key)));
        const own = all.filter(([key, value]) => value !== getDefault(getOption(plugin, key)));
        if (all.length) settings[plugin] = Object.fromEntries(all);
        if (own.length) changed[plugin] = Object.fromEntries(own);
    }

    return {
        config: { v: 1, app: "pc", name: cleanName(name), moggcord: VERSION, on, settings },
        changed,
        names: sortForPost(on, changed)
    };
}

export function planConfig({ app, v, on, settings, moggcord }: ParsedConfig["payload"]): ConfigPlan {
    if (app === "mobile") throw new Error(t("This config is for Moggcord on phones, so it can't be used on a PC."));
    if (app !== "pc" || v !== 1 || !Array.isArray(on)) throw new Error(t("This config is from a newer Moggcord. Update Moggcord, then try again."));

    const names = [...new Set<unknown>(on)].filter((name): name is string => typeof name === "string" && PLUGIN_NAME.test(name)).slice(0, MAX_PLUGINS);
    const wanted = names.filter(isShareablePlugin);
    if (!wanted.length) throw new Error(t("This config doesn't turn on any plugins this app has"));

    const different: SharedSettings = {};
    for (const plugin of wanted) {
        const shared = isObject(settings) && Object.hasOwn(settings, plugin) && (settings as Record<string, unknown>)[plugin];
        if (!isObject(shared)) continue;

        const changes = Object.entries(publicSettings(Plugins[plugin], key => (shared as Record<string, unknown>)[key])).filter(([key, value]) => value !== getCurrentValue(plugin, key));
        if (changes.length) different[plugin] = Object.fromEntries(changes);
    }

    const chosen = getChosenPlugins();
    return {
        on: wanted.filter(name => !chosen.includes(name)),
        off: chosen.filter(name => !Plugins[name].hidden && !wanted.includes(name)),
        settings: different,
        missing: names.filter(name => !Object.hasOwn(Plugins, name)),
        isFromNewer: typeof moggcord === "string" && VERSION_NUMBER.test(moggcord) && moggcord.localeCompare(VERSION, undefined, { numeric: true }) > 0
    };
}

export async function applyConfig({ on, off, settings }: ConfigPlan, onlyThis: boolean) {
    try {
        await createSnapshot("config");
    } catch (err) {
        logger.error("Couldn't take a snapshot", err);
        throw new Error(t("Your current setup couldn't be saved, so nothing was changed."));
    }

    let restartNeeded = false;
    for (const [plugin, values] of Object.entries(settings)) {
        for (const [key, value] of Object.entries(values)) {
            const option = getOption(plugin, key);
            if ("restartNeeded" in option && option.restartNeeded && isPluginEnabled(plugin)) restartNeeded = true;

            try {
                Settings.plugins[plugin][key] = value;
            } catch (err) {
                logger.error(`${plugin} couldn't switch to the new ${key} while running`, err);
                restartNeeded = true;
            }
        }
    }

    return switchPlugins({ on, off: onlyThis ? off : [] }) || restartNeeded;
}

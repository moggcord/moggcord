/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { pluginRequiresRestart, startDependenciesRecursive, startPlugin, stopPlugin } from "@api/PluginManager";
import { getChosenPlugins, IS_SAFE_MODE, isChoosablePlugin } from "@api/SafeMode";
import { PluginProfile, Settings } from "@api/Settings";
import { takeSnapshot } from "@api/SettingsSnapshots";
import { Logger } from "@utils/Logger";

import Plugins from "~plugins";

const logger = new Logger("PluginProfiles", "#9ccbff");

function setEnabled(name: string, enabled: boolean) {
    try {
        Settings.plugins[name].enabled = enabled;
    } catch (err) {
        logger.error(`${name} couldn't react to being turned ${enabled ? "on" : "off"}`, err);
    }
}

function turnOn(name: string) {
    const plugin = Plugins[name];
    setEnabled(name, true);
    if (IS_SAFE_MODE) return true;

    const { restartNeeded, failures } = startDependenciesRecursive(plugin);
    if (failures.length) logger.warn(`${name} is on, but these helpers didn't start: ${failures.join(", ")}`);

    return restartNeeded || pluginRequiresRestart(plugin) || !startPlugin(plugin);
}

function turnOff(name: string) {
    const plugin = Plugins[name];
    setEnabled(name, false);

    return IS_SAFE_MODE || pluginRequiresRestart(plugin) || !!plugin.started && !stopPlugin(plugin);
}

export function previewProfile({ plugins }: PluginProfile) {
    const wanted = new Set(plugins.filter(isChoosablePlugin));
    const chosen = new Set(getChosenPlugins());

    return {
        on: [...wanted].filter(name => !chosen.has(name)),
        off: [...chosen].filter(name => !wanted.has(name))
    };
}

export const switchPlugins = ({ on, off }: Record<"on" | "off", string[]>) => [...off.map(turnOff), ...on.map(turnOn)].includes(true);

export async function switchToProfile(profile: PluginProfile) {
    await takeSnapshot("profile");

    return switchPlugins(previewProfile(profile));
}

export function saveCurrentAsProfile(name: string) {
    Settings.pluginProfiles = [...Settings.pluginProfiles, { id: crypto.randomUUID(), name, plugins: getChosenPlugins().sort() }];
}

export function updateProfile(id: string, change: Partial<PluginProfile>) {
    Settings.pluginProfiles = Settings.pluginProfiles.map(profile => profile.id === id ? { ...profile, ...change } : profile);
}

export function deleteProfile(id: string) {
    Settings.pluginProfiles = Settings.pluginProfiles.filter(profile => profile.id !== id);
}

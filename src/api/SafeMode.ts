/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { PlainSettings } from "@api/Settings";
import { type BootState, NORMAL_BOOT } from "@shared/bootGuard";
import { Logger } from "@utils/Logger";
import { relaunch } from "@utils/native";
import { getFactoryPatchedBy } from "@webpack/patcher";

import Plugins from "~plugins";

const logger = new Logger("SafeMode", "#f0b232");

const HEALTHY_AFTER = 15_000;

function begin(): BootState {
    if (IS_REPORTER || IS_WEB) return NORMAL_BOOT;

    try {
        return VencordNative.boot.begin() ?? NORMAL_BOOT;
    } catch (err) {
        logger.error("Couldn't read the start record", err);
        return NORMAL_BOOT;
    }
}

export const bootState = begin();

export const IS_SAFE_MODE = bootState.safeMode;

export const isChoosablePlugin = (name: string) => name in Plugins && !Plugins[name].required && !name.endsWith("API");

export function getChosenPlugins() {
    return Object.entries(PlainSettings.plugins)
        .filter(([name, plugin]) => plugin?.enabled && isChoosablePlugin(name))
        .map(([name]) => name);
}

export function getPluginsChangedSinceGoodStart() {
    if (!bootState.lastGood.length) return [];

    const lastGood = new Set(bootState.lastGood);
    return getChosenPlugins().filter(name => !lastGood.has(name));
}

let healthyTimer: ReturnType<typeof setTimeout> | undefined;
let onGoodStart: (() => void) | undefined;

function scheduleConfirm() {
    clearTimeout(healthyTimer);
    healthyTimer = setTimeout(() => {
        VencordNative.boot.confirm(getChosenPlugins()).catch(err => logger.error("Couldn't save the good start", err));
        onGoodStart?.();
        onGoodStart = undefined;
    }, HEALTHY_AFTER);
}

export function watchStart(callback?: () => void) {
    if (IS_REPORTER || IS_WEB) return;
    onGoodStart = callback;
    scheduleConfirm();
}

export function findSuspects(error: unknown) {
    const stack = error instanceof Error ? error.stack ?? "" : String(error ?? "");
    const suspects = new Set<string>();

    for (const [, moduleId] of stack.matchAll(/WebpackModule(\d+)/g)) {
        for (const plugin of getFactoryPatchedBy(moduleId) ?? []) suspects.add(plugin);
    }

    return [...suspects];
}

export function noteCrash(error: unknown) {
    if (IS_REPORTER || IS_WEB) return;

    clearTimeout(healthyTimer);

    const suspects = findSuspects(error);
    if (suspects.length) VencordNative.boot.reportCrash(suspects).catch(err => logger.error("Couldn't save the crash", err));
}

export function noteRecovered() {
    if (IS_REPORTER || IS_WEB) return;
    scheduleConfirm();
}

export async function restartInSafeMode() {
    await VencordNative.boot.requestSafeMode();
    relaunch();
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { LocaleStore } from "@webpack/common";

import locales, { strings } from "~locales";
import Plugins from "~plugins";

const logger = new Logger("I18n");
const originals = new WeakMap<object, Record<string, string>>();

let translations = new Map<string, string>();
let appliedLocale: string | undefined;

export const t = (text: string) => translations.get(text) ?? text;

function resolveLocale(locale: string) {
    if (locale in locales) return locale;
    const language = locale.split("-")[0];
    return Object.keys(locales).find(code => code.split("-")[0] === language);
}

async function unpack<T>(packed: string): Promise<T> {
    const bytes = Uint8Array.from(atob(packed), c => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return JSON.parse(await new Response(stream).text());
}

async function loadLocale(code: string) {
    const [sources, translated] = await Promise.all([unpack<string[]>(strings), unpack<Array<string | null>>(locales[code])]);
    return new Map(sources.flatMap((source, i) => translated[i] == null ? [] : [[source, translated[i]] as const]));
}

function translateField(target: Record<string, any>, key: string) {
    const saved = originals.get(target) ?? {};
    originals.set(target, saved);

    if (typeof target[key] !== "string") return;
    saved[key] ??= target[key];
    target[key] = t(saved[key]);
}

function translatePlugins() {
    for (const plugin of Object.values(Plugins)) {
        translateField(plugin, "description");

        for (const option of [...Object.values(plugin.settings?.def ?? {}), ...Object.values(plugin.options ?? {})]) {
            translateField(option, "description");
            if ("options" in option && Array.isArray(option.options))
                for (const choice of option.options) translateField(choice, "label");
        }
    }
}

async function applyLocale() {
    const code = resolveLocale(LocaleStore.locale);
    if (code === appliedLocale) return;
    appliedLocale = code;

    try {
        translations = code ? await loadLocale(code) : new Map();
        translatePlugins();
    } catch (err) {
        logger.error(`Could not load the ${code} translation`, err);
    }
}

export function initI18n() {
    if (IS_REPORTER) return;

    void applyLocale();
    LocaleStore.addChangeListener(applyLocale);
}

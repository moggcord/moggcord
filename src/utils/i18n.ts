/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

let translations = new Map<string, string>();

export const setTranslations = (map: Map<string, string>) => translations = map;

export function t(key: string, vars?: Record<string, string | number>) {
    let text = translations.get(key) ?? key;
    for (const [name, value] of Object.entries(vars ?? {}))
        text = text.replaceAll(`{${name}}`, () => String(value));
    return text;
}

export const useI18n = () => ({ t });

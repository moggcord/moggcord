/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Theme } from "../types";

export const apiUrl = "https://themes.equicord.org/api";
export const snapshotUrl = "https://raw.githubusercontent.com/Equicord/Equithemes.org/master/themes.json";
const maxContentLength = 4 * 1024 * 1024;

export function validThemeContent(content: unknown): content is string {
    return typeof content === "string" && content.length > 0 && content.length <= maxContentLength
        && (content.endsWith("=") ? content.length % 4 === 0 : content.length % 4 !== 1)
        && /^[A-Za-z0-9+/]+={0,2}$/.test(content);
}

function parseThemes(value: unknown, snapshot: boolean): Theme[] {
    if (!value || typeof value !== "object") throw new Error("The theme catalogue is invalid.");
    const entries: unknown[] = Object.values(value);
    if (entries.length > 2000) throw new Error("The theme catalogue is too large.");
    const themes = entries.filter((entry): entry is Theme => {
        if (!entry || typeof entry !== "object") return false;
        const theme = entry as Partial<Theme>;
        const authors = Array.isArray(theme.author) ? theme.author : [theme.author];
        return /^\d+$/.test(String(theme.id)) && typeof theme.name === "string" && theme.name.length > 0
            && typeof theme.description === "string" && typeof theme.type === "string"
            && Array.isArray(theme.tags) && theme.tags.every(tag => typeof tag === "string")
            && authors.length > 0 && authors.every(author => author && typeof author.discord_name === "string" && typeof author.discord_snowflake === "string")
            && (!snapshot || validThemeContent(theme.content));
    });
    if (entries.length && !themes.length) throw new Error("The theme catalogue contains no valid themes.");
    return themes.map(theme => ({ ...theme, snapshot, source: theme.source || `${apiUrl}/${theme.id}` }))
        .sort((a, b) => new Date(b.release_date).getTime() - new Date(a.release_date).getTime());
}

export async function fetchThemeCatalog(fetcher: typeof fetch = fetch): Promise<Theme[]> {
    const load = async (url: string, snapshot: boolean) => {
        const response = await fetcher(url, { credentials: "omit", signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error(`Theme server answered with ${response.status}`);
        return parseThemes(await response.json(), snapshot);
    };
    try { return await load(`${apiUrl}/themes`, false); }
    catch { return load(snapshotUrl, true); }
}

export function getThemeUrl(theme: Theme): string {
    if (!theme.snapshot) return `${apiUrl}/${theme.id}`;
    if (!validThemeContent(theme.content)) throw new Error("The saved theme content is invalid.");
    return `data:text/css;base64,${theme.content}#theme-library-${encodeURIComponent(String(theme.id))}`;
}

export function matchesThemeUrl(theme: Theme, url: string): boolean {
    return url === `${apiUrl}/${theme.id}`
        || (url.startsWith("data:text/css;base64,") && url.endsWith(`#theme-library-${encodeURIComponent(String(theme.id))}`));
}

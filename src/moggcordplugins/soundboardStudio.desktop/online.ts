/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { PluginNative } from "@utils/types";

export interface OnlineSound {
    id: string;
    name: string;
    url: string;
}

const ORIGIN = "https://www.myinstants.com";
const SOUND_PATH = "/media/sounds/";
const MAX_HTML_BYTES = 1024 * 1024;
const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const MAX_RESULTS = 60;
const MAX_NAME_LENGTH = 120;
const MAX_URL_LENGTH = 2048;

function helpers(): PluginNative<typeof import("./native")> {
    const native = typeof VencordNative === "undefined" ? undefined : VencordNative.pluginHelpers?.SoundboardStudio;
    if (typeof native?.searchSounds !== "function" || typeof native.getSound !== "function")
        throw new Error("Online sounds need the local Soundboard Studio helper. Restart this Discord client after installing this update.");
    return native as PluginNative<typeof import("./native")>;
}

function soundURL(value: string): URL | undefined {
    if (value.length > MAX_URL_LENGTH || value.includes("\\") || value.includes("/../") || value.includes("/./")) return;
    const absolute = value.startsWith(SOUND_PATH) ? `${ORIGIN}${value}` : value;
    if (!/^https:\/\/www\.myinstants\.com\/media\/sounds\/[^?#]+\.mp3$/i.test(absolute)) return;
    try {
        const url = new URL(absolute);
        const file = decodeURIComponent(url.pathname.slice(SOUND_PATH.length));
        if (url.origin !== ORIGIN || url.username || url.password || url.port || url.search || url.hash
            || !url.pathname.startsWith(SOUND_PATH) || !file.toLowerCase().endsWith(".mp3")
            || !file || /[/\\?#\u0000-\u001f\u007f]/.test(file)) return;
        return url;
    } catch { return; }
}

function safeSearchMarkup(html: string): string {
    const allowed = new Set(["div", "a", "button"]);
    const blocked = new Set(["script", "style", "iframe", "object", "svg", "math", "template", "noscript"]);
    const output: string[] = [];
    let ignoring: string | undefined;
    for (const token of html.matchAll(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+|</g)) {
        const value = token[0];
        const tag = /^<(\/?)\s*([a-zA-Z][\w:-]*)/.exec(value);
        if (tag) {
            const name = tag[2].toLowerCase();
            if (ignoring) {
                if (tag[1] && name === ignoring) ignoring = undefined;
                continue;
            }
            if (blocked.has(name)) {
                if (!tag[1] && !/\/\s*>$/.test(value)) ignoring = name;
                continue;
            }
            if (!allowed.has(name)) continue;
            if (tag[1]) { output.push(`</${name}>`); continue; }
            const attributes: string[] = [];
            for (const attribute of value.matchAll(/\s(class|onclick)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
                const key = attribute[1].toLowerCase() === "onclick" ? "data-sbst-play" : "class";
                const escaped = (attribute[2] ?? attribute[3]).replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
                attributes.push(`${key}="${escaped}"`);
            }
            output.push(`<${name}${attributes.length ? ` ${attributes.join(" ")}` : ""}>`);
            continue;
        }
        if (!ignoring && !value.startsWith("<!--")) output.push(value.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
    }
    return output.join("");
}

export function parseOnlineSounds(html: string): OnlineSound[] {
    if (typeof html !== "string" || new TextEncoder().encode(html).byteLength > MAX_HTML_BYTES)
        throw new Error("The sound search response is too large.");
    const document = new DOMParser().parseFromString(safeSearchMarkup(html), "text/html");
    const sounds: OnlineSound[] = [];
    const seen = new Set<string>();
    for (const instant of document.querySelectorAll("div.instant")) {
        const button = instant.querySelector("button.small-button[data-sbst-play]");
        const play = button?.getAttribute("data-sbst-play")?.match(/^\s*play\(\s*(['"])(\/media\/sounds\/[^'"]+\.mp3)\1\s*,/i);
        const url = play ? soundURL(play[2]) : undefined;
        const name = instant.querySelector("a.instant-link")?.textContent?.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
        if (!url || !name || seen.has(url.href)) continue;
        seen.add(url.href);
        sounds.push({ id: `myinstants:${url.pathname}`, name, url: url.href });
        if (sounds.length >= MAX_RESULTS) break;
    }
    return sounds;
}

export async function searchOnlineSounds(query: string, page = 1): Promise<OnlineSound[]> {
    return parseOnlineSounds(await helpers().searchSounds(query, page));
}

export async function fetchOnlineSound(sound: OnlineSound): Promise<Blob> {
    const url = sound && typeof sound.url === "string" ? soundURL(sound.url) : undefined;
    if (!url) throw new Error("Choose a sound from the Myinstants search results.");
    const result = await helpers().getSound(url.href);
    if (!(result?.data instanceof ArrayBuffer) || !result.data.byteLength || result.data.byteLength > MAX_AUDIO_BYTES || result.type !== "audio/mpeg")
        throw new Error("The downloaded sound could not be verified.");
    return new Blob([result.data], { type: result.type });
}

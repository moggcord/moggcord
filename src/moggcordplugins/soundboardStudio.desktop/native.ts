/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const ORIGIN = "https://www.myinstants.com";
const SOUND_PATH = "/media/sounds/";
const MAX_HTML_BYTES = 1024 * 1024;
const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const MAX_QUERY_LENGTH = 100;
const MAX_PAGE = 20;
const MAX_URL_LENGTH = 2048;
const REQUEST_TIMEOUT_MS = 15_000;
const AUDIO_TYPES = new Set(["audio/mpeg", "audio/mp3", "audio/x-mpeg", "audio/x-mp3"]);

function soundURL(value: string): URL {
    if (typeof value !== "string" || value.length > MAX_URL_LENGTH
        || !/^https:\/\/www\.myinstants\.com\/media\/sounds\/[^?#]+\.mp3$/i.test(value))
        throw new Error("Choose a sound from the Myinstants search results.");
    const url = new URL(value);
    const file = decodeURIComponent(url.pathname.slice(SOUND_PATH.length));
    if (url.origin !== ORIGIN || url.username || url.password || url.port || url.search || url.hash
        || !url.pathname.startsWith(SOUND_PATH) || !file.toLowerCase().endsWith(".mp3")
        || !file || /[/\\?#\u0000-\u001f\u007f]/.test(file)
        || value.includes("\\") || value.includes("/../") || value.includes("/./"))
        throw new Error("Choose a sound from the Myinstants search results.");
    return url;
}

async function request(url: URL, maxBytes: number, audio: boolean): Promise<{ data: ArrayBuffer; type: string; }> {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    try {
        const response = await fetch(url.href, {
            signal, redirect: "manual", credentials: "omit",
            headers: { Accept: audio ? "audio/mpeg" : "text/html", "User-Agent": "Moggcord-SoundboardStudio/1.0" }
        });
        if (response.status >= 300 && response.status < 400)
            throw new Error("Myinstants redirected the request. This request was stopped.");
        if (response.status === 429) throw new Error("Myinstants is busy. Try again later.");
        if (!response.ok) throw new Error(`Myinstants could not complete this request (${response.status}).`);
        const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ?? "";
        if (audio ? !AUDIO_TYPES.has(type) : type !== "text/html")
            throw new Error("Myinstants returned an unexpected file type.");
        const contentLength = Number(response.headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > maxBytes)
            throw new Error(audio ? "This sound is larger than 32 MB." : "The sound search response is too large.");
        if (!response.body) throw new Error("Myinstants returned an empty response.");
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;
                total += value.byteLength;
                if (total > maxBytes) {
                    await reader.cancel();
                    throw new Error(audio ? "This sound is larger than 32 MB." : "The sound search response is too large.");
                }
                chunks.push(value);
            }
        } finally { reader.releaseLock(); }
        if (!total) throw new Error("Myinstants returned an empty response.");
        const data = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            data.set(chunk, offset);
            offset += chunk.byteLength;
        }
        if (audio && !(data[0] === 0x49 && data[1] === 0x44 && data[2] === 0x33)
            && !(data.length >= 4 && data[0] === 0xff && (data[1] & 0xe0) === 0xe0))
            throw new Error("Myinstants did not return a valid MP3 sound.");
        return { data: data.buffer, type: audio ? "audio/mpeg" : type };
    } catch (error) {
        if (signal.aborted) throw new Error("The Myinstants request timed out. Try again.");
        throw error;
    }
}

export async function searchSounds(_: unknown, query: string, page = 1): Promise<string> {
    if (typeof query !== "string" || !query.trim() || query.length > MAX_QUERY_LENGTH || /[\u0000-\u001f\u007f]/.test(query))
        throw new Error("Enter a sound name with at most 100 characters.");
    if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) throw new Error("Choose a search page between 1 and 20.");
    const url = new URL("/en/search/", ORIGIN);
    url.searchParams.set("name", query.trim());
    if (page > 1) url.searchParams.set("page", String(page));
    const { data } = await request(url, MAX_HTML_BYTES, false);
    return new TextDecoder("utf-8").decode(data);
}

export async function getSound(_: unknown, value: string): Promise<{ data: ArrayBuffer; type: string; }> {
    return request(soundURL(value), MAX_AUDIO_BYTES, true);
}

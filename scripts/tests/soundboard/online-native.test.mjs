/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(import.meta.url);
const ts = require("typescript");
const nativeCode = ts.transpileModule(readFileSync(join(root, "src/moggcordplugins/soundboardStudio.desktop/native.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const rendererCode = ts.transpileModule(readFileSync(join(root, "src/moggcordplugins/soundboardStudio.desktop/online.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0]);
const SOUND = "https://www.myinstants.com/media/sounds/airhorn.mp3";

function nativeHarness(fetcher = async () => new Response(MP3, { headers: { "content-type": "audio/mpeg" } }), abort = false) {
    const calls = [];
    const timeouts = [];
    const module = { exports: {} };
    const context = vm.createContext({
        module, exports: module.exports, URL, Uint8Array, ArrayBuffer, TextDecoder,
        AbortSignal: { timeout(milliseconds) { timeouts.push(milliseconds); return abort ? AbortSignal.abort() : new AbortController().signal; } },
        fetch: async (...args) => { calls.push(args); return fetcher(...args); }
    });
    vm.runInContext(nativeCode, context);
    return { api: module.exports, calls, timeouts };
}

function rendererHarness(rows = []) {
    const calls = [];
    const state = { html: "fixture", data: MP3.buffer, type: "audio/mpeg", helperReads: 0 };
    const module = { exports: {} };
    const context = vm.createContext({
        module, exports: module.exports, URL, ArrayBuffer, Blob, TextEncoder,
        DOMParser: class {
            parseFromString(html, type) {
                calls.push({ html, type });
                return { querySelectorAll(selector) {
                    assert.equal(selector, "div.instant");
                    return rows.map(row => ({ querySelector(selector) {
                        if (selector === "button.small-button[data-sbst-play]") return row.onclick === undefined ? null : { getAttribute: () => row.onclick };
                        if (selector === "a.instant-link") return { textContent: row.name };
                        throw new Error("Unexpected selector");
                    } }));
                } };
            }
        }
    });
    Object.defineProperty(context, "VencordNative", { configurable: true, get() {
        state.helperReads++;
        return { pluginHelpers: { SoundboardStudio: {
            async searchSounds(query, page) { calls.push({ query, page }); return state.html; },
            async getSound(url) { calls.push({ url }); return { data: state.data, type: state.type }; }
        } } };
    } });
    vm.runInContext(rendererCode, context);
    return { api: module.exports, state, calls, context };
}

test("native helpers make no requests at import and expose only the two IPC methods", () => {
    const { api, calls } = nativeHarness();
    assert.deepEqual(Object.keys(api).sort(), ["getSound", "searchSounds"]);
    assert.equal(calls.length, 0);
});

test("search uses a fixed HTTPS origin, encoded query and bounded page without credentials or redirects", async () => {
    const { api, calls, timeouts } = nativeHarness(async () => new Response("<html>airhorn</html>", { headers: { "content-type": "text/html; charset=utf-8" } }));
    const html = await api.searchSounds({}, "airhorn & brass", 2);
    assert.equal(html, "<html>airhorn</html>");
    const [url, options] = calls[0];
    assert.equal(url, "https://www.myinstants.com/en/search/?name=airhorn+%26+brass&page=2");
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    assert.deepEqual(timeouts, [15_000]);
});

test("invalid search arguments are rejected before network access", async () => {
    const { api, calls } = nativeHarness();
    for (const [query, page] of [["", 1], ["a".repeat(101), 1], ["air\nhorn", 1], ["airhorn", 0], ["airhorn", 21], ["airhorn", 1.5]])
        await assert.rejects(api.searchSounds({}, query, page));
    assert.equal(calls.length, 0);
});

test("audio URL validation rejects alternate hosts, schemes, credentials, explicit ports and encoded traversal", async () => {
    const { api, calls } = nativeHarness();
    for (const url of [
        "http://www.myinstants.com/media/sounds/a.mp3", "https://myinstants.com/media/sounds/a.mp3",
        "https://www.myinstants.com.evil.test/media/sounds/a.mp3", "https://user@www.myinstants.com/media/sounds/a.mp3",
        "https://www.myinstants.com:443/media/sounds/a.mp3", "https://www.myinstants.com/media/sounds/a.mp3?x=1",
        "https://www.myinstants.com/media/sounds/a.mp3#x", "https://www.myinstants.com/media/sounds/a%2fb.mp3",
        "https://www.myinstants.com/media/sounds/a%5cb.mp3", "https://www.myinstants.com/media/sounds/%00a.mp3",
        "https://www.myinstants.com/media/sounds/x/../a.mp3", "https://www.myinstants.com/media/sounds/a.wav",
        "file:///media/sounds/a.mp3", "https://www.myinstants.com/media/sounds/%zz.mp3"
    ]) await assert.rejects(api.getSound({}, url));
    assert.equal(calls.length, 0);
});

test("audio download verifies MP3 MIME and bytes and returns an exact ArrayBuffer", async () => {
    const { api } = nativeHarness();
    const result = await api.getSound({}, SOUND);
    assert.equal(result.type, "audio/mpeg");
    assert.deepEqual(new Uint8Array(result.data), MP3);
    const wrongType = nativeHarness(async () => new Response("<html>not audio</html>", { headers: { "content-type": "text/html" } }));
    await assert.rejects(wrongType.api.getSound({}, SOUND), /file type/);
    const wrongBytes = nativeHarness(async () => new Response("<html>not audio</html>", { headers: { "content-type": "audio/mpeg" } }));
    await assert.rejects(wrongBytes.api.getSound({}, SOUND), /valid MP3/);
});

test("cross-host redirects and HTTP errors never trigger another request", async () => {
    for (const status of [302, 307, 401, 429, 500]) {
        const { api, calls } = nativeHarness(async () => new Response(null, { status, headers: { location: "https://evil.test/sound.mp3" } }));
        await assert.rejects(api.getSound({}, SOUND));
        assert.equal(calls.length, 1);
        assert.equal(calls[0][1].redirect, "manual");
    }
});

test("declared and actual response sizes are bounded, including decompressed streaming bodies", async () => {
    const declaredHTML = nativeHarness(async () => new Response("tiny", { headers: { "content-type": "text/html", "content-length": String(1024 * 1024 + 1) } }));
    await assert.rejects(declaredHTML.api.searchSounds({}, "airhorn"), /too large/);
    const streamedHTML = nativeHarness(async () => new Response("x".repeat(1024 * 1024 + 1), { headers: { "content-type": "text/html" } }));
    await assert.rejects(streamedHTML.api.searchSounds({}, "airhorn"), /too large/);
    const audio = nativeHarness(async () => new Response(MP3, { headers: { "content-type": "audio/mpeg", "content-length": String(32 * 1024 * 1024 + 1) } }));
    await assert.rejects(audio.api.getSound({}, SOUND), /32 MB/);
    let cancelled = false;
    const streamingAudio = nativeHarness(async () => ({
        ok: true, status: 200, headers: new Headers({ "content-type": "audio/mpeg" }), body: { getReader: () => ({
            read: async () => ({ done: false, value: new Uint8Array(32 * 1024 * 1024 + 1) }),
            cancel: async () => { cancelled = true; }, releaseLock() {}
        }) }
    }));
    await assert.rejects(streamingAudio.api.getSound({}, SOUND), /32 MB/);
    assert.equal(cancelled, true);
});

test("timed out requests produce a bounded user-facing error", async () => {
    const { api } = nativeHarness(async () => { throw new DOMException("aborted", "AbortError"); }, true);
    await assert.rejects(api.getSound({}, SOUND), /timed out/);
});

test("renderer import does not access native helpers or start network work", () => {
    const { state, calls } = rendererHarness();
    assert.equal(state.helperReads, 0);
    assert.equal(calls.length, 0);
});

test("inert parser reads play paths without evaluating onclick and filters unsafe or duplicate results", () => {
    const { api, calls, context } = rendererHarness([
        { name: " DJ   Airhorn ", onclick: "play('/media/sounds/airhorn.mp3', 'loader', 'airhorn')" },
        { name: "Duplicate", onclick: "play('/media/sounds/airhorn.mp3', 'loader', 'other')" },
        { name: "Evil host", onclick: "play('https://evil.test/a.mp3', 'loader', 'other')" },
        { name: "Traversal", onclick: "play('/media/sounds/a%2fb.mp3', 'loader', 'other')" },
        { name: "No player", onclick: "alert('should never execute')" },
        { name: "Literal <script> text", onclick: "play('/media/sounds/brass.mp3', 'loader', 'brass'); globalThis.executed=true" }
    ]);
    const result = api.parseOnlineSounds("<script>globalThis.executed=true</script>");
    assert.equal(result.length, 2);
    assert.equal(result[0].name, "DJ Airhorn");
    assert.equal(result[0].url, SOUND);
    assert.equal(result[1].name, "Literal <script> text");
    assert.equal(context.executed, undefined);
    assert.deepEqual(calls, [{ html: "", type: "text/html" }]);
});

test("resource and event markup never reaches the inert DOM parser, including malformed text boundaries", () => {
    const { api, calls } = rendererHarness();
    api.parseOnlineSounds(`<img src="https://evil.test/image"><iframe src="https://evil.test/frame"><div>hidden</div></iframe>
        <script>globalThis.executed=true;<img src="https://evil.test/script-image"></script>
        <svg><image href="https://evil.test/svg"></image></svg><object data="https://evil.test/object"></object>
        <div class="instant" style="background:url(https://evil.test/css)" background="https://evil.test/background">
        <button class="small-button" src="https://evil.test/button" onmouseover="fetch('bad')" onclick="play('/media/sounds/airhorn.mp3', 'loader', 'id')"></button>
        <a class="instant-link" href="https://evil.test/link" ping="https://evil.test/ping">Airhorn &amp; Brass</a></div><img src="unterminated`);
    const { html } = calls[0];
    for (const forbidden of ["evil.test", "<img", "<iframe", "<script", "<svg", "<object", "onmouseover", "globalThis"])
        assert.ok(!html.includes(forbidden), forbidden);
    const tags = html.match(/<[^>]+>/g).join("");
    for (const forbidden of [" href=", " src=", " style=", " onclick="]) assert.ok(!tags.includes(forbidden), forbidden);
    assert.ok(html.includes('data-sbst-play="play('));
    assert.ok(html.includes("Airhorn &amp; Brass"));
    assert.ok(html.includes("&lt;img"));
});

test("renderer helper wrappers run only for explicit search or download and validate returned binary data", async () => {
    const { api, calls, state } = rendererHarness([{ name: "Airhorn", onclick: "play('/media/sounds/airhorn.mp3', 'loader', 'airhorn')" }]);
    const results = await api.searchOnlineSounds("airhorn", 1);
    assert.equal(results.length, 1);
    assert.ok(calls.some(call => call.query === "airhorn" && call.page === 1));
    const blob = await api.fetchOnlineSound(results[0]);
    assert.equal(blob.type, "audio/mpeg");
    assert.equal(blob.size, MP3.byteLength);
    const requests = calls.length;
    await assert.rejects(api.fetchOnlineSound({ id: "bad", name: "bad", url: "https://evil.test/a.mp3" }));
    assert.equal(calls.length, requests);
    state.type = "text/html";
    await assert.rejects(api.fetchOnlineSound(results[0]), /could not be verified/);
    state.type = "audio/mpeg";
    state.data = new ArrayBuffer(0);
    await assert.rejects(api.fetchOnlineSound(results[0]), /could not be verified/);
});

test("missing native helpers fail clearly without renderer fetch fallback", async () => {
    const { api, context } = rendererHarness();
    Object.defineProperty(context, "VencordNative", { value: { pluginHelpers: {} }, configurable: true });
    await assert.rejects(api.searchOnlineSounds("airhorn"), /local Soundboard Studio helper/);
});

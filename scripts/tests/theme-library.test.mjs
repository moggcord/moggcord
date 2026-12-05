/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const source = join(repository, "src/moggcordplugins/themeLibrary");
const compiled = mkdtempSync(join(tmpdir(), "moggcord-theme-library-"));
mkdirSync(join(compiled, "utils"));
for (const name of ["utils/catalog.ts", "native.ts", "types.ts"]) {
    const code = transformSync(readFileSync(join(source, name), "utf8"), { loader: "ts", format: "cjs", target: "node24" }).code;
    writeFileSync(join(compiled, name.replace(/\.ts$/, ".js")), code);
}
after(() => {
    assert.equal(dirname(compiled), resolve(tmpdir()));
    assert(basename(compiled).startsWith("moggcord-theme-library-"));
    rmSync(compiled, { recursive: true, force: true });
});
const require = createRequire(import.meta.url);
const catalog = require(join(compiled, "utils/catalog.js"));
const { fetchThemeCatalog, getThemeUrl, matchesThemeUrl, validThemeContent, apiUrl, snapshotUrl } = catalog;
const Native = require(join(compiled, "native.js"));
const fixture = (id = 91) => ({
    id, name: "Example", description: "A theme fixture.",
    content: Buffer.from("/* CSS */\n:root { --example: blue; }").toString("base64"),
    type: "theme", author: { discord_name: "Author", discord_snowflake: "123456789012345678" },
    tags: ["theme"], thumbnail_url: "https://themes.equicord.org/example.png",
    release_date: "2026-12-01T00:00:00Z", likes: 3
});
const response = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });

test("a healthy theme service remains authoritative without contacting the snapshot", async () => {
    const calls = [];
    const themes = await fetchThemeCatalog(async (url, options) => {
        calls.push(url);
        assert.equal(options.credentials, "omit");
        assert(options.signal);
        return response([fixture()]);
    });
    assert.deepEqual(calls, [apiUrl + "/themes"]);
    assert.equal(themes[0].snapshot, false);
    assert.equal(getThemeUrl(themes[0]), apiUrl + "/91");
});

test("HTTP 500 and network errors use the official snapshot without authentication", async () => {
    for (const failure of [() => response({ status: 500 }, false), () => { throw new TypeError("Network unavailable"); }]) {
        const calls = [];
        const themes = await fetchThemeCatalog(async (url, options) => {
            calls.push(url);
            assert.equal(options.credentials, "omit");
            assert.equal(options.headers, undefined);
            return calls.length === 1 ? failure() : response([fixture()]);
        });
        assert.deepEqual(calls, [apiUrl + "/themes", snapshotUrl]);
        assert.equal(themes.length, 1);
        assert.equal(themes[0].snapshot, true);
        const link = getThemeUrl(themes[0]);
        assert(link.startsWith("data:text/css;base64,"));
        assert.equal(await (await fetch(link)).text(), "/* CSS */\n:root { --example: blue; }");
    }
});

test("snapshot themes and snippets with multiple authors or unpadded CSS retain their data", async () => {
    const theme = fixture(91);
    const snippet = {
        ...fixture("97"), type: "snippet", tags: ["snippet", "dark"],
        release_date: "2026-12-02T00:00:00Z", content: Buffer.from("a{}").toString("base64").replace(/=+$/, ""),
        author: [theme.author, { discord_name: "Second author", discord_snowflake: "234567890123456789" }]
    };
    const themes = await fetchThemeCatalog(async url => url === snapshotUrl ? response([theme, snippet]) : response({}, false));
    assert.deepEqual(themes.map(item => item.id), ["97", 91]);
    assert.equal(themes[0].type, "snippet");
    assert.equal(themes[0].author.length, 2);
    for (const entry of themes) {
        assert(entry.snapshot);
        const url = getThemeUrl(entry);
        assert(matchesThemeUrl(entry, url));
        assert.equal(await (await fetch(url)).text(), Buffer.from(entry.content, "base64").toString("utf8"));
    }
});

test("saved API links and older snapshot contents retain the same theme identity", () => {
    const theme = { ...fixture(), snapshot: true };
    assert(matchesThemeUrl(theme, apiUrl + "/91"));
    const old = getThemeUrl({ ...theme, content: Buffer.from("old css").toString("base64") });
    assert(matchesThemeUrl(theme, old));
    assert(!matchesThemeUrl(theme, apiUrl + "/191"));
    assert(!matchesThemeUrl(theme, "https://other.example/91"));
    assert(!matchesThemeUrl(theme, getThemeUrl({ ...theme, id: 191 })));
});

test("loading a fallback catalog preserves enabled selections, pins and custom names", async () => {
    const theme = { ...fixture(), snapshot: true };
    const legacy = apiUrl + "/91";
    const olderSnapshot = getThemeUrl({ ...theme, content: Buffer.from("old css").toString("base64") });
    const replacement = getThemeUrl(theme);
    const external = "https://example.com/personal.css";
    const settings = {
        enabledThemeLinks: [legacy, external],
        themeLinks: [legacy, external],
        pinnedThemes: [olderSnapshot, external, "local.theme.css"],
        themeNames: { [legacy]: "My library theme", [external]: "My personal theme", "local.theme.css": "My local theme" },
        plugins: { ThemeLibrary: { hideWarningCard: true } }
    };
    const effects = [];
    let stateIndex = 0;
    let loaded;
    const loadedPromise = new Promise(resolve => { loaded = resolve; });
    const common = {
        React: { createElement: component => component?.name === "ThemeTab" ? component() : null },
        useState: initial => {
            const index = stateIndex++;
            return [initial, () => { if (index === 0) loaded(); }];
        },
        useEffect: effect => effects.push(effect)
    };
    const fetcher = async url => url === snapshotUrl ? response([fixture()]) : response({}, false);
    const module = { exports: {} };
    const code = transformSync(readFileSync(join(source, "components/ThemeTab.tsx"), "utf8"), {
        loader: "tsx", format: "cjs", target: "node24"
    }).code;
    runInNewContext(code, {
        module, exports: module.exports, AbortSignal, fetch: fetcher,
        require: name => {
            if (name === "@api/Settings") return { Settings: settings };
            if (name === "@api/DataStore") return { get: async () => undefined };
            if (name === "@webpack/common") return common;
            if (name === "@moggcordplugins/themeLibrary/types") return require(join(compiled, "types.js"));
            if (name === "@components/settings") return { wrapTab: component => component };
            if (name === "@utils/Logger") return { Logger: class { error(error) { throw error; } } };
            if (name === "@utils/i18n") return { t: value => value };
            if (name === "@webpack") return { findCssClassesLazy: () => ({}) };
            if (name === "../utils/catalog") return { ...catalog, fetchThemeCatalog: () => fetchThemeCatalog(fetcher) };
            return {};
        }
    });
    module.exports.default();
    const cleanup = effects[0]();
    await loadedPromise;
    cleanup();
    assert.deepEqual(settings.enabledThemeLinks, [replacement, external]);
    assert.deepEqual(settings.themeLinks, [replacement, external]);
    assert.deepEqual(settings.pinnedThemes, [replacement, external, "local.theme.css"]);
    assert.equal(settings.themeNames[replacement], "My library theme");
    assert.equal(settings.themeNames[external], "My personal theme");
    assert.equal(settings.themeNames["local.theme.css"], "My local theme");
    assert(!Object.hasOwn(settings.themeNames, legacy));
});

test("invalid documents, malformed base64 and oversized CSS cannot become themes", async () => {
    await assert.rejects(fetchThemeCatalog(async () => response({ status: 500, message: "Internal error" })), /no valid themes/);
    await assert.rejects(fetchThemeCatalog(async url => url === snapshotUrl ? response([{ ...fixture(), content: "not base64!" }]) : response({}, false)), /no valid themes/);
    for (const content of ["A", "A==", "", "a".repeat(4 * 1024 * 1024 + 1), "<style>"]) assert(!validThemeContent(content));
});

test("native snapshot downloads preserve bytes and stay inside the chosen directory", async () => {
    const directory = join(compiled, "themes");
    mkdirSync(directory);
    const text = "/* Unverändert: äöü */\n:root { --example: blue; }";
    const theme = { ...fixture(), name: "../Folder\\escaped", content: Buffer.from(text).toString("base64"), snapshot: true };
    await Native.downloadTheme(null, directory, theme);
    const destination = Native.getThemesDir(null, directory, theme);
    assert.equal(dirname(destination), directory);
    assert.equal(readFileSync(destination, "utf8"), text);
    assert(await Native.themeExists(null, directory, theme));
    await assert.rejects(Native.downloadTheme(null, directory, { ...theme, name: "Invalid", content: "!!" }), /invalid/);
    assert(!existsSync(join(directory, "Invalid.theme.css")));
});

test("a failed live download never writes the HTTP error response as a stylesheet", async () => {
    const directory = join(compiled, "failed-download");
    mkdirSync(directory);
    const previous = globalThis.fetch;
    globalThis.fetch = async () => response({ message: "Internal Server Error" }, false);
    try {
        await assert.rejects(Native.downloadTheme(null, directory, fixture()), /500/);
        assert.deepEqual(readdirSync(directory), []);
    } finally { globalThis.fetch = previous; }
});

test("the modified TypeScript and TSX modules compile with the project compiler", () => {
    for (const filename of ["types.ts", "components/ThemeTab.tsx", "components/ThemeCard.tsx", "components/LikesComponent.tsx"]) {
        assert.doesNotThrow(() => transformSync(readFileSync(join(source, filename), "utf8"), {
            loader: filename.endsWith(".tsx") ? "tsx" : "ts", format: "esm", target: "esnext"
        }), filename);
    }
});

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { transform } from "esbuild";

async function load(filename, imports) {
    const source = await readFile(new URL(filename, import.meta.url), "utf8");
    const compiled = await transform(source, { loader: "ts", format: "cjs" });
    const module = { exports: {} };
    vm.runInNewContext(compiled.code, { module, exports: module.exports, require: name => {
        assert(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
        return imports[name];
    } });
    return module.exports;
}

const plugin = (await load("../../src/plugins/_api/serverList.ts", {
    "@utils/constants": { Devs: { kemo: {} } },
    "@utils/types": Object.assign(definition => definition, { __esModule: true, default: definition => definition })
})).default;
const { canonicalizeMatch, canonicalizeReplace } = await load("../../src/utils/patches.ts", {
    "./intlHash": { runtimeHashMessageKey: () => { throw new Error("Unexpected translation lookup"); } }
});

// The shape of Discord's December 2026 guild bar module: the round button is a local, not an export
const guildBarModule = `"use strict";n.d(t,{A:()=>ra});var i=n(1),r=n(2);let rb="DOWNLOAD_APPS";let G=function(e){let{ref:t,...n}=e,{id:a,tooltip:_,lowerBadgeSize:f}=n;return a};function ra(){return G({id:"x"})}`;

test("the server list API exports Discord's round server-list button so the Read All icon can be drawn", () => {
    const patch = plugin.patches.find(p => guildBarModule.includes(p.find));
    assert(patch, "a patch finds the guild bar module");
    const match = canonicalizeMatch(patch.replacement.match);
    const patched = guildBarModule.replace(match, canonicalizeReplace(patch.replacement.replace, "ServerListAPI"));
    assert.notEqual(patched, guildBarModule);

    const exports = {};
    vm.runInNewContext(patched, { t: exports, n: Object.assign(() => ({}), { d: (target, getters) => { for (const key in getters) Object.defineProperty(target, key, { get: getters[key], enumerable: true }); } }) });
    assert.equal(typeof exports.GuildlessServerListItemComponent, "function");
    const source = String(exports.GuildlessServerListItemComponent);
    assert(source.includes("tooltip:") && source.includes("lowerBadgeSize:"), "ServerListItem's findComponentByCode finds it");
    assert.equal(exports.A(), "x", "Discord's own export still works");
});

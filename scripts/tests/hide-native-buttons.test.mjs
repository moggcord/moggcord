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

const source = await readFile(new URL("../../src/plugins/_core/hideNativeButtons.ts", import.meta.url), "utf8");
const plugin = (await load("../../src/plugins/_core/hideNativeButtons.ts", {
    "@utils/constants": { Devs: { Ven: {} } },
    "@utils/types": { __esModule: true, default: definition => definition }
})).default;
const { canonicalizeMatch, canonicalizeReplace } = await load("../../src/utils/patches.ts", {
    "./intlHash": { runtimeHashMessageKey: () => { throw new Error("Unexpected translation lookup"); } }
});

// The shape of Discord's December 2026 inbox button in the title bar
const titleBarModule = `function az(e){let{"data-jump-section":i}=e,r=em.useRef(null),a=em.useRef(null),s=(0,aK.KC)();return(0,D.jsx)(aY.U,{targetElementRef:r,children:(e,t,n,l)=>(0,D.jsxs)("div",{className:a$.P0,children:[(0,D.jsx)("div",{className:t_()(a$.U6,{[a$.zt]:s}),children:(0,D.jsx)(rV.A,{...n,icon:aV.InboxIcon,onClick:e,showBadge:l,selected:t,"data-jump-section":i,ref:r})}),(0,D.jsx)("span",{className:a$.zV,ref:a,"aria-hidden":!0}),(0,D.jsx)(aW,{location:"inbox-button",targetElementRef:r})]})})}`;

test("HideNativeButtons keeps Discord's inbox in every language", () => {
    const css = source.slice(source.indexOf("const CSS = `"), source.indexOf("`;"));
    const hidden = [...css.matchAll(/\[aria-label="([^"]+)"\]/g)].map(m => m[1]);
    assert.ok(hidden.includes("Help") && hidden.includes("DevTools"));
    for (const inbox of ["Inbox", "Posteingang", "Boîte de réception", "Boite de réception"])
        assert.ok(!hidden.includes(inbox), `${inbox} is hidden`);
});

test("the inbox's wrapper gets a mark that themes can't outweigh", () => {
    const patch = plugin.patches.find(p => titleBarModule.includes(p.find));
    assert(patch, "a patch finds the inbox button");
    const patched = titleBarModule.replace(
        canonicalizeMatch(patch.replacement.match),
        canonicalizeReplace(patch.replacement.replace, "HideNativeButtons")
    );
    assert.equal(patched.split("data-moggcord-inbox").length, 2, "one mark");
    assert.ok(patched.includes(`(0,D.jsxs)("div",{"data-moggcord-inbox":"",className:a$.P0,children:[`), "the mark sits on the wrapper");
    assert.ok(source.includes("[data-moggcord-inbox]:not(#moggcord)"));
});

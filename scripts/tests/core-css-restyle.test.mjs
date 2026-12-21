/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

const dir = new URL("../../src/api/", import.meta.url);

// Splits at the top level only, so the commas and spaces inside :is() or :has() stay
function splitTop(text, at) {
    const parts = [""];
    let depth = 0;
    for (const c of text) {
        if (c === "(" || c === "[") depth++;
        else if (c === ")" || c === "]") depth--;
        if (depth === 0 && at.test(c)) parts.push("");
        else parts[parts.length - 1] += c;
    }
    return parts.map(p => p.trim()).filter(Boolean);
}

const closing = (text, open) => {
    for (let i = open, depth = 0; i < text.length; i++) {
        if (text[i] === "(") depth++;
        else if (text[i] === ")" && --depth === 0) return i;
    }
    return -1;
};

/**
 * What makes a :has() costly: one that isn't on the element being styled, one on a bare tag, or one looking for a bare
 * tag. Each lets nearly any change on the page set the browser restyling most of it, as the account panel's did.
 */
function costlyHas(selector) {
    const problems = [];
    for (let i = selector.indexOf(":has("); i !== -1; i = selector.indexOf(":has(", i + 1)) {
        const end = closing(selector, i + 4);
        if (splitTop(selector.slice(end + 1), /[\s>+~]/).length > 1 || /^[\s>+~]/.test(selector.slice(end + 1)))
            problems.push("styles other elements than the one it's on");
        const compound = splitTop(selector.slice(0, i), /[\s>+~]/).pop() ?? "";
        if (!/[.#[]/.test(compound)) problems.push("sits on a bare tag");
        if (splitTop(selector.slice(i + 5, end), /[\s>+~]/).some(part => !/^[.#[:]/.test(part)))
            problems.push("looks for a bare tag");
    }
    return problems;
}

async function selectors() {
    const found = [];
    for (const name of (await readdir(dir)).filter(n => n.endsWith(".css"))) {
        const css = (await readFile(new URL(name, dir), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
        for (const chunk of css.split("}")) {
            const parts = chunk.split("{");
            if (parts.length < 2) continue;
            for (const selector of splitTop(parts[parts.length - 2], /,/)) found.push({ name, selector });
        }
    }
    return found;
}

test("the check finds the :has() rules that made Discord lag behind the mouse", () => {
    assert.notDeepEqual(costlyHas("div:has(> .vc-user-area-btns) > *"), []);
    assert.notDeepEqual(costlyHas("div:has(> .vc-user-area-row)"), []);
    assert.notDeepEqual(costlyHas("div:has(> div > .vc-user-area-row)"), []);
    assert.deepEqual(costlyHas('[role="dialog"]:has(> [class*="drawerSizingWrapper_"])'), []);
    assert.deepEqual(costlyHas("div[data-vc-user-area-buttons] > *"), []);
});

test("Moggcord's always-on CSS has no :has() that sets every change on the page restyling most of it", async () => {
    const all = await selectors();
    // Read: the theme fix keeps its :has(), which only restyles the picker's own dialog
    assert.ok(all.some(s => s.selector.startsWith('[role="dialog"]:has(')), "the CSS was read");
    const costly = all.map(s => ({ ...s, problems: costlyHas(s.selector) })).filter(s => s.problems.length);
    assert.deepEqual(costly, []);
});

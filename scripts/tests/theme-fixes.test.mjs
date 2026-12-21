/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../../src/api/ThemeFixes.css", import.meta.url), "utf8");
const rules = Object.fromEntries([...css.matchAll(/([^{}/]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [
    selector.trim(),
    Object.fromEntries(body.split(";").map(d => d.split(":").map(s => s.trim())).filter(([k, v]) => k && v))
]));

test("Moggcord loads the theme fixes with the theme API", async () => {
    const themes = await readFile(new URL("../../src/api/Themes.ts", import.meta.url), "utf8");
    assert.match(themes, /^import "\.\/ThemeFixes\.css";$/m);
});

test("a theme's popout glass no longer covers the chat behind the emoji picker", () => {
    // Discord's picker dialog spans the whole chat to place its drawer, so it must stay unpainted
    const dialog = rules['[role="dialog"]:has(> [class*="drawerSizingWrapper_"])'];
    assert.ok(dialog, "the picker's dialog is reset");
    for (const [property, value] of [["background", "none"], ["box-shadow", "none"], ["backdrop-filter", "none"], ["overflow", "visible"]])
        assert.equal(dialog[property], `${value} !important`, property);
});

test("Dapple's glass goes behind the picker itself, and nothing does without Dapple", () => {
    const glass = rules['[role="dialog"] > [class*="drawerSizingWrapper_"]::before'];
    assert.ok(glass, "the drawer gets a surface");
    assert.equal(glass.background, "var(--dp-menu-bg, none)");
    assert.equal(glass["box-shadow"], "var(--dp-menu-shadow, none)");
    assert.equal(glass["backdrop-filter"], "var(--dp-menu-filter, none)");
    assert.equal(glass["pointer-events"], "none");
    // Same corners as the picker's content
    assert.equal(glass["border-radius"], "var(--radius-lg)");
});

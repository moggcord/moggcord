/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../../src/api/ThemeFixes.css", import.meta.url), "utf8");
const parse = text => Object.fromEntries([...text.matchAll(/([^{}/]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [
    selector.trim().replace(/\s+/g, " "),
    Object.fromEntries(body.split(";").map(d => {
        const at = d.indexOf(":");
        return [d.slice(0, at).trim(), d.slice(at + 1).trim()];
    }).filter(([k, v]) => k && v))
]));
const contrastAt = css.indexOf("@media (prefers-contrast: more)");
const rules = parse(css.slice(0, contrastAt));
const contrastRules = parse(css.slice(css.indexOf("{", contrastAt) + 1));

const lightProfile = ".custom-user-profile-theme.theme-light, .custom-user-profile-theme .theme-light";
const darkProfile = ".custom-user-profile-theme:is(.theme-dark, .theme-darker, .theme-midnight), .custom-user-profile-theme :is(.theme-dark, .theme-darker, .theme-midnight)";

// Relative luminance of a #rgb or #rrggbb color
function luminance(hex) {
    const digits = hex.slice(1).length === 3 ? [...hex.slice(1)].map(c => c + c) : hex.slice(1).match(/../g);
    const [r, g, b] = digits.map(c => {
        const v = parseInt(c, 16) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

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

test("under Dapple, a white profile gets dark text and a black profile light text, whatever the app's theme", () => {
    for (const [selector, rulesOf] of [[lightProfile, rules], [darkProfile, rules], [lightProfile, contrastRules], [darkProfile, contrastRules]]) {
        const labels = rulesOf[selector];
        assert.ok(labels, selector);
        for (const name of ["--dp-label", "--dp-label-2", "--dp-label-3"]) {
            const value = luminance(labels[name]);
            if (selector === lightProfile) assert.ok(value < 0.05, `${name} is dark on light profiles`);
            else assert.ok(value > 0.75, `${name} is light on dark profiles`);
        }
    }
});

test("profiles only get Dapple's own variables, so nothing changes without Dapple", () => {
    for (const rulesOf of [rules, contrastRules])
        for (const selector of [lightProfile, darkProfile])
            for (const property of Object.keys(rulesOf[selector]))
                assert.ok(property.startsWith("--dp-"), `${selector} sets ${property}`);
});

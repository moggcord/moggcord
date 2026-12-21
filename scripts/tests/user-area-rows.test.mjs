/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

const entry = fileURLToPath(new URL("../../src/api/UserArea.tsx", import.meta.url));
const bundled = build({
    entryPoints: [entry], bundle: true, write: false, format: "cjs", platform: "neutral",
    loader: { ".css": "empty" }, jsx: "transform", jsxFactory: "VencordCreateElement",
    plugins: [{ name: "stubs", setup: b => b.onResolve({ filter: /^(@|\.\/HeaderBar$)/ }, ({ path }) => ({ path, external: true })) }],
}).then(r => r.outputFiles[0].text);

const styles = new Map();
async function load() {
    const imports = {
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@utils/Logger": { Logger: class { error() { } } },
        "@utils/misc": { classes: (...names) => names.filter(Boolean).join(" ") },
        "@webpack": { findComponentByCodeLazy: () => () => null },
        "@webpack/common": { useEffect() { }, useLayoutEffect() { }, useRef: () => ({}), useState: v => [v, () => { }] },
        "./HeaderBar": { addStealthListener() { }, removeStealthListener() { }, isStealthModeEnabled: () => false },
    };
    const module = { exports: {} };
    vm.runInNewContext(await bundled, {
        module, exports: module.exports, VencordCreateElement: () => null,
        getComputedStyle: el => styles.get(el) ?? {},
        require: name => {
            assert(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
            return imports[name];
        },
    });
    return module.exports;
}

const box = width => ({ getBoundingClientRect: () => ({ width }) });

// Discord's account panel as its CSS lays it out: 8px gaps and padding, mute and deafen with their device menus
function panel({ width, plugins, nameRoom }) {
    const row = { children: Array.from({ length: plugins }, () => box(32)) };
    const buttons = { children: [row, box(49), box(49), box(32)] };
    const account = {};
    const panelEl = { clientWidth: width, children: [account, buttons] };
    row.parentElement = buttons;
    buttons.parentElement = panelEl;
    styles.set(buttons, { columnGap: "8px" });
    styles.set(panelEl, { columnGap: "8px", paddingLeft: "8px", paddingRight: "8px" });
    styles.set(account, { minWidth: `${nameRoom}px` });
    return row;
}

test("Plugin buttons stay beside Discord's while the name keeps the room Discord gives it", async () => {
    const { _needsOwnRow } = await load();
    assert.equal(_needsOwnRow(panel({ width: 284, plugins: 0, nameRoom: 112 })), false);
    // 400px leave the name 264px: one button fits, three would push settings out
    assert.equal(_needsOwnRow(panel({ width: 400, plugins: 1, nameRoom: 112 })), false);
    assert.equal(_needsOwnRow(panel({ width: 400, plugins: 3, nameRoom: 112 })), true);
});

test("Plugin buttons get their own row before they push settings out or cover the avatar", async () => {
    const { _needsOwnRow } = await load();
    assert.equal(_needsOwnRow(panel({ width: 284, plugins: 1, nameRoom: 112 })), true);
    assert.equal(_needsOwnRow(panel({ width: 284, plugins: 7, nameRoom: 112 })), true);
    // Discord lets the name shrink away in narrow panels, but the avatar keeps its place
    assert.equal(_needsOwnRow(panel({ width: 224, plugins: 0, nameRoom: 0 })), false);
    assert.equal(_needsOwnRow(panel({ width: 224, plugins: 1, nameRoom: 0 })), true);
});

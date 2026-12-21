/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
async function load({ hooks = {}, createElement = () => null, globals = {} } = {}) {
    const imports = {
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@utils/Logger": { Logger: class { error() { } } },
        "@utils/misc": { classes: (...names) => names.filter(Boolean).join(" ") },
        "@webpack": { findComponentByCodeLazy: () => () => null },
        "@webpack/common": { useEffect() { }, useLayoutEffect() { }, useRef: () => ({}), useState: v => [v, () => { }], ...hooks },
        "./HeaderBar": { addStealthListener() { }, removeStealthListener() { }, isStealthModeEnabled: () => false },
    };
    const module = { exports: {} };
    vm.runInNewContext(await bundled, {
        ...globals,
        module, exports: module.exports, VencordCreateElement: createElement,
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

// Discord's button row and the panel, keeping the attributes set on them
function markable(row) {
    for (const el of [row.parentElement, row.parentElement.parentElement]) {
        el.marks = new Map();
        el.setAttribute = (name, value) => el.marks.set(name, String(value));
        el.removeAttribute = name => el.marks.delete(name);
    }
    return { row, buttons: row.parentElement, panelEl: row.parentElement.parentElement };
}

test("Discord's button row and the panel are marked for the CSS while the plugin buttons are there", async () => {
    const { _markPanel } = await load();
    const { row, buttons, panelEl } = markable(panel({ width: 284, plugins: 2, nameRoom: 112 }));

    let unmark = _markPanel(row, false);
    assert.equal(buttons.marks.get("data-vc-user-area-buttons"), "");
    assert.equal(panelEl.marks.has("data-vc-user-area-panel"), false);
    unmark();

    unmark = _markPanel(row, true);
    assert.equal(buttons.marks.get("data-vc-user-area-buttons"), "row");
    assert.equal(panelEl.marks.get("data-vc-user-area-panel"), "row");
    unmark();
    assert.equal(buttons.marks.size + panelEl.marks.size, 0);
});

test("The account panel's plugin buttons mark Discord's panel, and take the marks with them when they go", async () => {
    const { row, buttons, panelEl } = markable(panel({ width: 284, plugins: 2, nameRoom: 112 }));
    const effects = [];
    const { _renderButtons } = await load({
        // The buttons have a row of their own
        hooks: { useLayoutEffect: effect => effects.push(effect), useRef: () => ({ current: row }), useState: v => [v === false ? true : v, () => { }] },
        createElement: (type, props) => ({ type, props }),
        globals: { ResizeObserver: class { observe() { } disconnect() { } }, MutationObserver: class { observe() { } disconnect() { } }, requestAnimationFrame: () => 0, cancelAnimationFrame() { } },
    });
    const [element] = _renderButtons({});
    element.type(element.props);

    const cleanups = effects.map(effect => effect()).filter(Boolean);
    assert.equal(buttons.marks.get("data-vc-user-area-buttons"), "row");
    assert.equal(panelEl.marks.get("data-vc-user-area-panel"), "row");
    for (const cleanup of cleanups) cleanup();
    assert.equal(buttons.marks.size + panelEl.marks.size, 0);
});

test("The CSS finds Discord's row and panel by those marks, not :has(), which restyled nearly the whole page on every change", async () => {
    const css = (await readFile(new URL("../../src/api/UserArea.css", import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /:has\(/);
    assert.match(css, /div\[data-vc-user-area-buttons\] > \* \{\s*flex-shrink: 0;/);
    assert.match(css, /div\[data-vc-user-area-buttons="row"\] \{\s*display: contents !important;/);
    assert.match(css, /div\[data-vc-user-area-panel="row"\] \{\s*flex-wrap: wrap !important;\s*height: auto !important;/);
});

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

const BUTTONS_MARK = "data-vc-user-area-buttons";
const PANEL_MARK = "data-vc-user-area-panel";
const LEFT = 20;
const PADDING = 8;
const GAP = 8;
// Mute and deafen with their device menus, then settings
const DISCORD_BUTTONS = [49, 49, 32];

/**
 * Discord's account panel, laid out like the browser does it: the buttons sit on the right, the name gives way to them
 * down to nameMin, and what doesn't fit then runs out of the panel. Marked "row", the plugin buttons are on a row above,
 * and the name gives way completely
 */
function accountPanel({ width, plugins, nameMin = 112, nameplate = false }) {
    const state = { width, plugins: Array(plugins).fill(32), discord: [...DISCORD_BUTTONS] };
    const element = (place, style = {}) => {
        const marks = new Map();
        return {
            marks, style, children: [],
            setAttribute: (name, value) => marks.set(name, value),
            removeAttribute: name => marks.delete(name),
            getBoundingClientRect() {
                const [left, elementWidth] = place();
                return { left, width: elementWidth, right: left + elementWidth };
            },
        };
    };
    const inRow = (widths, index) => {
        const offset = widths.slice(0, index).reduce((sum, w) => sum + w + GAP, 0);
        const total = widths.reduce((sum, w) => sum + w + GAP, -GAP);
        const start = Math.max((ownRow() ? 0 : nameMin) + GAP, state.width - 2 * PADDING - total);
        return [LEFT + PADDING + start + offset, widths[index]];
    };

    const panel = element(() => [LEFT, state.width], { paddingLeft: `${PADDING}px`, paddingRight: `${PADDING}px`, columnGap: `${GAP}px` });
    const ownRow = () => panel.marks.get(PANEL_MARK) === "row";
    const buttons = element(() => [0, 0], { columnGap: `${GAP}px` });
    // Its buttons are laid out as if it weren't there
    const row = element(() => [0, 0]);
    const account = element(() => [LEFT + PADDING, nameMin], { minWidth: `${nameMin}px` });
    panel.children = [...nameplate ? [element(() => [LEFT, state.width + 1], { position: "absolute", minWidth: "auto" })] : [], account, buttons];

    const update = () => {
        row.children = state.plugins.map((_, i) => element(() => ownRow() ? inRow(state.plugins, i) : inRow([...state.plugins, ...state.discord], i)));
        buttons.children = [row, ...state.discord.map((_, i) => element(() =>
            ownRow() ? inRow(state.discord, i) : inRow([...state.plugins, ...state.discord], state.plugins.length + i)))];
    };
    update();
    row.parentElement = buttons;
    buttons.parentElement = panel;

    return {
        state, update, row, buttons, panel, ownRow,
        settingsInPanel: () => buttons.children.at(-1).getBoundingClientRect().right <= LEFT + state.width - PADDING,
        // A plugin button on its own row is above the avatar, not on it
        avatarFree: () => [...ownRow() ? [] : row.children, ...buttons.children.slice(1)]
            .every(button => button.getBoundingClientRect().left >= LEFT + PADDING + 40),
    };
}

/** Mounts the plugin buttons' component in the panel */
async function mount(options) {
    const area = accountPanel(options);
    const effects = [];
    const observers = [];
    class Observer {
        targets = new Set();
        constructor(callback) {
            this.callback = callback;
            observers.push(this);
        }
        observe(target) { this.targets.add(target); }
        disconnect() { this.targets.clear(); }
    }
    class ResizeObserver extends Observer { }
    class MutationObserver extends Observer { }

    const imports = {
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@utils/Logger": { Logger: class { error() { } } },
        "@webpack": { findComponentByCodeLazy: () => () => null },
        "@webpack/common": { useEffect() { }, useLayoutEffect: effect => effects.push(effect), useRef: () => ({ current: area.row }), useState: v => [v, () => { }] },
        "./HeaderBar": { addStealthListener() { }, removeStealthListener() { }, isStealthModeEnabled: () => false },
    };
    const module = { exports: {} };
    vm.runInNewContext(await bundled, {
        module, exports: module.exports, ResizeObserver, MutationObserver,
        VencordCreateElement: (type, props) => ({ type, props }),
        requestAnimationFrame: callback => { callback(); return 1; }, cancelAnimationFrame() { },
        getComputedStyle: el => el.style,
        require: name => {
            assert(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
            return imports[name];
        },
    });
    const [element] = module.exports._renderButtons({});
    element.type(element.props);
    const cleanups = effects.map(effect => effect()).filter(Boolean);

    const notify = (type, target) => {
        for (const observer of observers) if (observer instanceof type && observer.targets.has(target)) observer.callback([], observer);
    };
    return {
        ...area,
        /** Changes the panel's sizes or buttons, and tells whoever observes the changed element */
        change(changes, what = "panel") {
            Object.assign(area.state, changes);
            if (what === "panel") return notify(ResizeObserver, area.panel);
            if (what === "size") return notify(ResizeObserver, area.buttons.children.at(-1));
            area.update();
            notify(MutationObserver, what === "plugins" ? area.row : area.buttons);
        },
        unmount() { for (const cleanup of cleanups) cleanup(); },
        watched: () => observers.reduce((sum, { targets }) => sum + targets.size, 0),
    };
}

test("Plugin buttons stay beside Discord's while the name keeps the room Discord gives it", async () => {
    for (const options of [{ width: 284, plugins: 0 }, { width: 400, plugins: 1 }, { width: 400, plugins: 2 }]) {
        const area = await mount(options);
        assert.equal(area.ownRow(), false, JSON.stringify(options));
        assert.equal(area.settingsInPanel(), true, JSON.stringify(options));
    }
});

test("Plugin buttons get their own row before they push settings out or cover the avatar", async () => {
    for (const options of [
        { width: 400, plugins: 3 }, { width: 320, plugins: 1 }, { width: 320, plugins: 7 },
        // Discord lets the name shrink away in narrow panels, but the avatar keeps its place
        { width: 240, plugins: 1, nameMin: 0 },
    ]) {
        const area = await mount(options);
        assert.equal(area.ownRow(), true, JSON.stringify(options));
        assert.equal(area.buttons.marks.get(BUTTONS_MARK), "row");
        assert.equal(area.settingsInPanel() && area.avatarFree(), true, JSON.stringify(options));
    }
});

test("Settings stay in the panel at every width, also with a nameplate behind the name", async () => {
    for (const nameplate of [false, true]) for (let plugins = 1; plugins <= 4; plugins++) for (let width = 224; width <= 460; width += 4) {
        const options = { width, plugins, nameplate, nameMin: width - 2 * PADDING > 260 ? 112 : 0 };
        const area = await mount(options);
        assert.equal(area.settingsInPanel() && area.avatarFree(), true, JSON.stringify(options));
        // No taller than it has to be
        const oneRow = plugins * (32 + GAP) + DISCORD_BUTTONS.reduce((sum, w) => sum + w + GAP, -GAP);
        assert.equal(area.ownRow(), oneRow + GAP + Math.max(options.nameMin, 48) > width - 2 * PADDING, JSON.stringify(options));
    }
});

test("The panel is laid out again when a button comes or goes, or a size changes", async () => {
    const area = await mount({ width: 340, plugins: 1, nameplate: true });
    assert.equal(area.ownRow(), false);
    // The stream preview's button only shows while streaming
    area.change({ plugins: [32, 32] }, "plugins");
    assert.equal(area.ownRow(), true);
    area.change({ plugins: [32] }, "plugins");
    assert.equal(area.ownRow(), false);

    area.change({ width: 300 });
    assert.equal(area.ownRow(), true);
    area.change({ width: 340 });
    assert.equal(area.ownRow(), false);

    // A theme with wider buttons, then a new button from Discord
    area.change({ discord: [57, 57, 40] }, "size");
    assert.equal(area.ownRow(), true);
    area.change({ discord: [...DISCORD_BUTTONS] }, "size");
    assert.equal(area.ownRow(), false);
    area.change({ discord: [32, ...DISCORD_BUTTONS] }, "discord");
    assert.equal(area.ownRow() && area.settingsInPanel(), true);
});

test("The plugin buttons take their marks on Discord's panel with them when they go", async () => {
    const area = await mount({ width: 320, plugins: 2 });
    assert.equal(area.buttons.marks.get(BUTTONS_MARK), "row");
    assert.equal(area.panel.marks.get(PANEL_MARK), "row");
    area.unmount();
    assert.equal(area.buttons.marks.size + area.panel.marks.size, 0);
    assert.equal(area.watched(), 0);
});

test("The CSS finds Discord's row and panel by those marks, not :has(), which restyled nearly the whole page on every change", async () => {
    const css = (await readFile(new URL("../../src/api/UserArea.css", import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /:has\(/);
    assert.match(css, /div\[data-vc-user-area-buttons\] > \* \{\s*flex-shrink: 0;/);
    assert.match(css, /div\[data-vc-user-area-buttons="row"\] > \.vc-user-area-btns \{\s*display: flex;\s*flex: 1 0 100%;\s*order: -1;/);
    assert.match(css, /div\[data-vc-user-area-buttons="row"\] \{\s*display: contents !important;/);
    assert.match(css, /div\[data-vc-user-area-panel="row"\] \{\s*flex-wrap: wrap !important;\s*height: auto !important;/);
    // Else settings would wrap onto a third row in panels just wide enough for Discord to keep room for the name
    assert.match(css, /div\[data-vc-user-area-panel="row"\] > \* \{\s*min-width: 0;/);
});

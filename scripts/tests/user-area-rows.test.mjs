/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build, transform } from "esbuild";

const entry = fileURLToPath(new URL("../../src/api/UserArea.tsx", import.meta.url));
const bundled = build({
    entryPoints: [entry], bundle: true, write: false, format: "cjs", platform: "neutral",
    loader: { ".css": "empty" }, jsx: "transform", jsxFactory: "VencordCreateElement",
    plugins: [{ name: "stubs", setup: b => b.onResolve({ filter: /^(@|\.\/HeaderBar$)/ }, ({ path }) => ({ path, external: true })) }],
}).then(r => r.outputFiles[0].text);

async function load(stealth = false) {
    const imports = {
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@utils/Logger": { Logger: class { error() { } } },
        "@webpack": { findComponentByCodeLazy: () => () => null },
        "@webpack/common": { useEffect() { }, useState: v => [v, () => { }] },
        "./HeaderBar": { addStealthListener() { }, removeStealthListener() { }, isStealthModeEnabled: () => stealth },
    };
    const module = { exports: {} };
    // Without getComputedStyle, observers and the like: how the panel looks must not depend on when it was measured
    vm.runInNewContext(await bundled, {
        module, exports: module.exports,
        VencordCreateElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } }),
        require: name => {
            assert(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
            return imports[name];
        },
    });
    return module.exports;
}

const render = ([{ type, props }]) => type(props);

test("The plugin buttons render in one element, sorted by priority", async () => {
    const area = await load();
    area.addUserAreaButton("late", () => null, 5);
    area.addUserAreaButton("early", () => null, 1);
    const row = render(area._renderButtons({}));
    assert.equal(row.props.className, "vc-user-area-btns");
    assert.equal(row.props.children.map(({ props }) => props.key).join(), "early,late");
});

test("In stealth mode nothing is rendered, so the panel is Discord's own", async () => {
    const area = await load(true);
    area.addUserAreaButton("button", () => null);
    assert.equal(render(area._renderButtons({})), null);
});

test("The CSS gives the plugin buttons a row of their own only while there are any", async () => {
    const css = (await readFile(new URL("../../src/api/UserArea.css", import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
    const panel = 'div[data-vc-user-area-panel="row"]';
    const buttons = `${panel} > div[data-vc-user-area-buttons="row"]`;
    for (const rule of [
        ".vc-user-area-btns:empty { display: none !important; }",
        `${buttons} > .vc-user-area-btns { display: flex; flex: 1 0 100%; order: -1;`,
        `${buttons} { display: contents !important; }`,
        `${panel}:has(.vc-user-area-btns:not(:empty)) { flex-wrap: wrap !important; height: auto !important; }`,
        // Else settings would wrap onto a third row in panels just wide enough for Discord to keep room for the name
        `${panel} > * { min-width: 0; }`,
        "div[data-vc-user-area-buttons] > * { flex-shrink: 0; }",
    ]) assert(css.includes(rule), rule);
});

test("A reload after an update gets the styles of the running script, not those of the new one", async () => {
    const source = await readFile(new URL("../../src/main/ipcMain.ts", import.meta.url), "utf8");
    const styles = source.match(/let rendererCss: [\s\S]*?readRendererCss\(\)\);/)?.[0];
    const script = source.match(/let rendererJsCache: [\s\S]*?\n {4}\}\);/)?.[0];
    assert(styles && script);
    const { code } = await transform(`${styles}\n${script}`, { loader: "ts", target: "esnext" });
    for (const dev of [false, true]) {
        const files = { "renderer.js": "script 1", "renderer.css": "styles 1" };
        const handlers = {};
        const add = (name, handler) => { handlers[name] = handler; };
        vm.runInNewContext(code, {
            IS_DEV: dev, RENDERER_CSS_PATH: "renderer.css", __dirname: "", console,
            IpcEvents: { GET_RENDERER_CSS: "css", PRELOAD_GET_RENDERER_JS: "js" },
            ipcMain: { handle: add, on: add },
            join: (_, name) => name, existsSync: () => true,
            readFileSync: name => files[name], readFile: async name => files[name],
        });
        const reload = async () => {
            const event = {};
            handlers.js(event);
            return [event.returnValue, await handlers.css()].join();
        };
        assert.equal(await reload(), "script 1,styles 1");
        Object.assign(files, { "renderer.js": "script 2", "renderer.css": "styles 2" });
        assert.equal(await reload(), dev ? "script 1,styles 2" : "script 1,styles 1");
    }
});

test("Styles that couldn't be read are tried again", async () => {
    const source = await readFile(new URL("../../src/main/ipcMain.ts", import.meta.url), "utf8");
    const { code } = await transform(source.match(/let rendererCss: [\s\S]*?readRendererCss\(\)\);/)[0] + source.match(/let rendererJsCache: [\s\S]*?\n {4}\}\);/)[0], { loader: "ts", target: "esnext" });
    const handlers = {};
    const add = (name, handler) => { handlers[name] = handler; };
    let reads = 0;
    vm.runInNewContext(code, {
        IS_DEV: false, RENDERER_CSS_PATH: "renderer.css", __dirname: "", console,
        IpcEvents: { GET_RENDERER_CSS: "css", PRELOAD_GET_RENDERER_JS: "js" },
        ipcMain: { handle: add, on: add }, join: (_, name) => name, existsSync: () => true, readFileSync: () => "script",
        readFile: async () => { if (!reads++) throw new Error("locked"); return "styles"; },
    });
    handlers.js({});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await handlers.css(), "styles");
});

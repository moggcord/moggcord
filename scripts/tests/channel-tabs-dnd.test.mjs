/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { transform } from "esbuild";

const SYM_LAZY_GET = Symbol.for("vencord.lazy.get");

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

// A lazy find as @webpack makes it: calling it when nothing was found throws like Discord showed
function lazy(found) {
    const target = function () { };
    target[SYM_LAZY_GET] = () => found;
    return new Proxy(target, { apply: (t, self, args) => Reflect.apply(t[SYM_LAZY_GET](), self, args) });
}

const loadDnd = (useDrag, useDrop) => load("../../src/plugins/channelTabs/util/dnd.ts", {
    "@utils/lazy": { SYM_LAZY_GET },
    "@webpack/common": { useDrag, useDrop },
});

test("ChannelTabs draws its tabs and bookmarks without dragging when Discord's drag hooks can't be found", async () => {
    assert.throws(() => lazy(null)(), /called on null/);
    const { useDrag, useDrop } = await loadDnd(lazy(null), lazy(null));
    const [dragged, drag, preview] = useDrag(() => ({ type: "tab" }), []);
    const [dropped, drop] = useDrop(() => ({ accept: "tab" }), []);
    assert.equal(JSON.stringify([dragged, dropped]), "[{},{}]");
    const node = { id: "tab" };
    // drag(drop(ref)) still hands the element on
    assert.equal(drag(drop(node)), node);
    assert.equal(preview(node), node);
});

test("ChannelTabs uses Discord's drag hooks when they're there", async () => {
    const calls = [];
    const realDrag = (spec, deps) => { calls.push(["drag", deps]); return [{ isDragging: true }, "dragRef"]; };
    const realDrop = (spec, deps) => { calls.push(["drop", deps]); return [{ isOver: true }, "dropRef"]; };
    const { useDrag, useDrop } = await loadDnd(lazy(realDrag), lazy(realDrop));
    assert.deepEqual(useDrag(() => ({}), [1]), [{ isDragging: true }, "dragRef"]);
    assert.deepEqual(useDrop(() => ({}), [2]), [{ isOver: true }, "dropRef"]);
    assert.deepEqual(calls, [["drag", [1]], ["drop", [2]]]);
});

// The shape of the two exported react-dnd hooks in Discord's December 2026 build: no names left but react-dnd's own
// messages and the connector's fields
const discordUseDrag = 'function I(t,e){var w=(0,h.I)(t,e);(0,l.V)(!w.begin,"useDrag::spec.begin was deprecated in v14. Replace spec.begin() with spec.item().");return w}';
const discordUseDrop = "function O(t,e){var _=(0,f.I)(t,e),d=(0,c.useMemo)(function(){return new m(h.getBackend())},[h]);(0,o.E)(function(){return d.dropTargetOptions=s||null,d.reconnect(),function(){return d.disconnectDropTarget()}},[s]);return _}";

test("the drag hooks are looked for by code Discord's build still has", async () => {
    const source = await readFile(new URL("../../src/webpack/common/utils.ts", import.meta.url), "utf8");
    const finder = name => {
        const match = source.match(new RegExp(`export const ${name} = findByCodeLazy\\((.*)\\);\\r?$`, "m"));
        assert(match, `${name} is found by code`);
        return JSON.parse(`[${match[1]}]`);
    };
    const matches = (codes, fn) => codes.every(code => fn.includes(code));
    assert(matches(finder("useDrag"), discordUseDrag), "useDrag is found");
    assert(matches(finder("useDrop"), discordUseDrop), "useDrop is found");
    assert(!matches(finder("useDrag"), discordUseDrop) && !matches(finder("useDrop"), discordUseDrag), "each finds only its own hook");
    // What it looked for before, which this build doesn't have
    assert(!matches(["useDrop", "DropTargetMonitor"], discordUseDrop));
});

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import { transform } from "esbuild";

const components = "src/components/settings/tabs/plugins/components/";
const booleanSource = await readFile(components + "BooleanSetting.tsx", "utf8");
const textSource = await readFile(components + "TextSetting.tsx", "utf8");
const modalSource = await readFile("src/components/settings/tabs/plugins/PluginModal.tsx", "utf8");
const managerSource = await readFile("src/api/PluginManager.ts", "utf8");
const commonSource = await readFile(components + "Common.tsx", "utf8");

function declaration(source, name) {
    const file = ts.createSourceFile("fixture.tsx", source, ts.ScriptTarget.Latest, true);
    let found;
    function visit(node) {
        if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
        ts.forEachChild(node, visit);
    }
    visit(file);
    assert(found, `Missing ${name}`);
    return found.getText(file).replace(/^export /, "");
}

async function load(source, imports = {}, globals = {}) {
    const { code } = await transform(source, { loader: "tsx", format: "cjs", jsx: "transform" });
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, ...globals, require: name => {
        assert(Object.hasOwn(imports, name), "Unexpected import: " + name);
        return imports[name];
    } });
    return module.exports;
}

export async function fixture({ source = booleanSource, saved = {}, option = {}, extra = {} } = {}) {
    const errors = [], restarts = [], pending = new Map(), states = new Map();
    let slots, index;
    const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) } }) };
    const useState = initial => {
        const target = slots, key = index++;
        if (!(key in target)) target[key] = initial;
        return [target[key], value => { target[key] = value; }];
    };
    const OptionType = { BOOLEAN: "boolean", STRING: "string", CUSTOM: "custom" };
    const manager = await load(["isSettingDisabled", "isSettingHidden", "hasAnyVisibleSettings"].map(name => "export " + declaration(managerSource, name)).join("\n"));
    const common = await load("export " + declaration(commonSource, "resolveError"), {}, { t: value => value });
    common.SettingsSection = props => React.createElement("section", props, props.children);
    const { BooleanSetting } = await load(source, {
        "@api/PluginManager": manager,
        "@components/Switch": { Switch: props => React.createElement("switch", props) },
        "@webpack/common": { React, useState }, "./Common": common
    }, { React });
    const { TextSetting } = await load(textSource, {
        "@utils/i18n": { t: value => value },
        "@webpack/common": { React, useState, TextInput: props => React.createElement("input", props), TextArea: props => React.createElement("textarea", props) },
        "./Common": common
    }, { React });
    const settings = { store: { ...saved }, def: { DirectvoiceBoolean: { type: OptionType.BOOLEAN, description: "Use direct voice.", default: false, ...option }, ...extra } };
    const plugin = { name: "Fixture", settings };
    function ErrorBoundary() {}
    const { renderSettings } = await load("export " + declaration(modalSource, "renderSettings"), {}, {
        React, plugin, pluginSettings: settings.store, hasSettings: manager.hasAnyVisibleSettings(plugin),
        OptionType, isSettingHidden: manager.isSettingHidden, OptionComponentMap: { [OptionType.BOOLEAN]: BooleanSetting, [OptionType.STRING]: TextSetting },
        ErrorBoundary, Paragraph: props => React.createElement("p", props), t: value => value,
        debounce: callback => value => { pending.set(callback, () => callback(value)); },
        onRestartNeeded: key => restarts.push(key), onClose() {}
    });
    function render(node, key = "root") {
        if (Array.isArray(node)) return node.map((child, position) => render(child, `${key}.${position}`));
        if (!node || typeof node !== "object") return node;
        if (node.type === ErrorBoundary) {
            try { return render(node.props.children, key + ".boundary"); }
            catch (error) { errors.push(error); return null; }
        }
        if (typeof node.type === "function") {
            if (!states.has(key)) states.set(key, []);
            slots = states.get(key); index = 0;
            return render(node.type(node.props), key + ".component");
        }
        return { ...node, props: { ...node.props, children: render(node.props.children, key + ".children") } };
    }
    let tree;
    const rerender = () => { tree = render(renderSettings()); return tree; };
    const nodes = node => Array.isArray(node) ? node.flatMap(item => nodes(item)) : !node || typeof node !== "object" ? [] : [node, ...nodes(node.props.children)];
    rerender();
    return { settings, errors, restarts, rerender, nodes: () => nodes(tree), switches: () => nodes(tree).filter(node => node.type === "switch"), flush() { for (const callback of pending.values()) callback(); pending.clear(); } };
}

for (const [label, saved, expected] of [["default false", {}, false], ["saved true", { DirectvoiceBoolean: true }, true], ["saved false overriding default true", { DirectvoiceBoolean: false }, false]]) {
    test(`the plugin modal renders the Boolean toggle with ${label}`, async () => {
        const current = await fixture({ saved, option: label.includes("overriding") ? { default: true } : {} });
        assert.equal(current.errors.length, 0);
        assert.equal(current.switches().length, 1);
        assert.equal(current.switches()[0].props.checked, expected);
    });
}

test("a valid Boolean change persists through the modal callback and requests a required restart", async () => {
    let receiver, value;
    const current = await fixture({ option: { restartNeeded: true, isValid(input) { receiver = this; value = input; return true; } } });
    current.switches()[0].props.onChange(true);
    assert.equal(current.settings.store.DirectvoiceBoolean, undefined);
    current.flush();
    assert.equal(current.settings.store.DirectvoiceBoolean, true);
    assert.equal(receiver, current.settings);
    assert.equal(value, true);
    assert.deepEqual(current.restarts, ["DirectvoiceBoolean"]);
    current.rerender();
    assert.equal(current.switches()[0].props.checked, true);
});

for (const invalid of [false, "This value is not allowed."]) {
    test(`a validator returning ${JSON.stringify(invalid)} does not save or request a restart`, async () => {
        const current = await fixture({ saved: { DirectvoiceBoolean: false }, option: { restartNeeded: true, isValid() { return invalid; } } });
        current.switches()[0].props.onChange(true);
        current.flush(); current.rerender();
        assert.equal(current.settings.store.DirectvoiceBoolean, false);
        assert.deepEqual(current.restarts, []);
        assert.equal(current.nodes().find(node => node.type === "section").props.error, invalid === false ? "Invalid input provided" : invalid);
    });
}

test("the disabled rule receives defined settings and disables the visible Boolean toggle", async () => {
    let receiver;
    const current = await fixture({ option: { disabled() { receiver = this; return true; } } });
    assert.equal(current.errors.length, 0);
    assert.equal(current.switches().length, 1);
    assert.equal(current.switches()[0].props.disabled, true);
    assert.equal(receiver, current.settings);
    assert.equal(current.settings.store.DirectvoiceBoolean, undefined);
});

test("a second option still renders and saves through the same modal option contract", async () => {
    const current = await fixture({ extra: { label: { type: "string", description: "Display label.", default: "Original" } } });
    const input = current.nodes().find(node => node.type === "input");
    assert.equal(current.switches().length, 1);
    assert.equal(input.props.value, "Original");
    input.props.onChange("Changed"); current.flush();
    assert.equal(current.settings.store.label, "Changed");
    assert.equal(current.errors.length, 0);
});

test("custom and hidden settings stay out of the rendered controls", async () => {
    const current = await fixture({ extra: {
        custom: { type: "custom", description: "Internal state.", default: true },
        hidden: { type: "boolean", description: "Hidden Boolean.", hidden: true, default: true },
        conditionallyHidden: { type: "boolean", description: "Hidden by rule.", hidden() { return this.store.DirectvoiceBoolean === true; }, default: true }
    }, saved: { DirectvoiceBoolean: true } });
    assert.equal(current.switches().length, 1);
    assert.equal(current.errors.length, 0);
    assert.equal(current.nodes().filter(node => node.type === "section").length, 1);
});

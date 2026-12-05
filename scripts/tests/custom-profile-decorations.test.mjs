/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const directory = new URL("../../src/moggcordplugins/customProfile/", import.meta.url);
const source = readFileSync(new URL("collectibles.tsx", directory), "utf8");
const tree = ts.createSourceFile("collectibles.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const functions = tree.statements.filter(node =>
    ts.isFunctionDeclaration(node) && ["avatarDecoration", "getAvatarDecorationUrl"].includes(node.name?.text)
    || ts.isEnumDeclaration(node) && node.name.text === "CollectibleType"
    || ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => ["SKU_ID", "isDecoration"].includes(declaration.name.getText(tree)))
);
const output = ts.transpileModule(functions.map(node => node.getText(tree)).join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText;
const fixture = { skuId: "1420045363020038144", asset: "a_d34c0f51a48472baf6d63a84a9117f7f", name: "A Real Fungi" };

function helpers(products, render = () => "preview") {
    const exports = {};
    new Function("exports", "CollectiblesCategoryStore", "AvatarDecorationUtils", output)(exports, { products }, { getAvatarDecorationURL: render });
    return exports;
}

test("asset-only selections fall back to their asset instead of pretending it is a shop SKU", () => {
    const { avatarDecoration } = helpers(new Map());
    const decoration = avatarDecoration(fixture.asset);
    assert.equal(decoration.asset, fixture.asset);
    assert.equal(decoration.skuId, undefined);
});

test("existing asset selections resolve the current decoration item SKU when the catalog contains them", () => {
    const products = new Map([[fixture.skuId, { skuId: fixture.skuId, items: [{ type: 0, asset: fixture.asset, skuId: fixture.skuId }] }]]);
    const { avatarDecoration } = helpers(products);
    assert.deepEqual(avatarDecoration(fixture.asset), { asset: fixture.asset, skuId: fixture.skuId });
});

test("saved product selections retain a real numeric SKU and choose the decoration item", () => {
    const products = new Map([[fixture.skuId, { skuId: fixture.skuId, items: [{ type: 1, asset: "effect" }, { type: 0, asset: fixture.asset, skuId: fixture.skuId }] }]]);
    const { avatarDecoration } = helpers(products);
    assert.deepEqual(avatarDecoration(fixture.skuId), { asset: fixture.asset, skuId: fixture.skuId });
    assert.equal(helpers(new Map()).avatarDecoration(fixture.skuId).skuId, fixture.skuId);
});

test("preview metadata uses the official helper and preserves the animation choice", () => {
    let input;
    const { getAvatarDecorationUrl } = helpers(new Map(), value => { input = value; return "verified-preview"; });
    assert.equal(getAvatarDecorationUrl(fixture.asset), "verified-preview");
    assert.equal(input.avatarDecoration.asset, fixture.asset);
    assert.equal(input.avatarDecoration.skuId, undefined);
    assert.equal(input.size, 96);
    assert.equal(input.canAnimate, false);
    getAvatarDecorationUrl(fixture.asset, true);
    assert.equal(input.canAnimate, true);
});

test("a shared profile keeps the selected asset without mutating the real user's decoration", () => {
    const source = readFileSync(new URL("index.tsx", directory), "utf8");
    const tree = ts.createSourceFile("index.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const declaration = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "fakeSharedUser");
    assert(declaration);
    const code = ts.transpileModule(declaration.getText(tree) + "\nexport { fakeSharedUser };", {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText;
    const exports = {};
    new Function("exports", "_sharedUserCache", "_dataVersion", "MAX_CACHED_USERS", "avatarDecoration", code)(exports, new Map(), 1, 100, helpers(new Map()).avatarDecoration);
    const real = { id: "100000000000000001", username: "Original", avatarDecorationData: { asset: "original", skuId: "100000000000000002" } };
    const clone = exports.fakeSharedUser(real, { decorationAsset: fixture.asset });
    assert.notEqual(clone, real);
    assert.equal(clone.username, "Original");
    assert.equal(clone.avatarDecorationData.asset, fixture.asset);
    assert.equal(clone.avatarDecorationData.skuId, undefined);
    assert.deepEqual(real.avatarDecorationData, { asset: "original", skuId: "100000000000000002" });
});

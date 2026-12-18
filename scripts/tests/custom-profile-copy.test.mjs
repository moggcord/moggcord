/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../../src/moggcordplugins/customProfile/index.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("customProfile.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ["applyCopiedProfile", "adoptOwnProfile", "storeOwnProfile", "copySharedProfile", "syncCurrentUserData", "saveDataSync", "saveAllDataSync", "loadDataSync", "isMe", "updateCachedRealData"];
const functions = file.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text));
assert.equal(functions.length, names.length);
let fakeCurrentUser;
function visit(node) {
    if (ts.isMethodDeclaration(node) && node.name.getText(file) === "fakeCurrentUser") fakeCurrentUser = node;
    ts.forEachChild(node, visit);
}
visit(file);
assert(fakeCurrentUser);
const code = ts.transpileModule(functions.map(node => node.getText(file)).join("\n")
    + `\nexport { ${names.join(", ")} };\nexport const fakeCurrentUser = { ${fakeCurrentUser.getText(file)} }.fakeCurrentUser;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText;

const previous = { username: "Previous", globalName: "Previous name", badgeFlags: 0, nitro: false };
const other = { username: "Other account", globalName: "Other name", badgeFlags: 64 };
const copied = { username: "Copied", globalName: "Copied name", badgeFlags: 512, nitro: false };
const clone = value => JSON.parse(JSON.stringify(value));

function setup({ active = "self", storage, cold = false, enabled = true } = {}) {
    const records = storage ?? new Map([
        ["all-data", JSON.stringify({ self: previous, friend: other })],
        ["all-enabled", JSON.stringify({ self: enabled, friend: true })],
        ["data", JSON.stringify(previous)], ["enabled", enabled ? "1" : "0"]
    ]);
    const writes = [], toasts = [];
    let activeId = active, shared = null, renders = 0;
    const exports = {};
    const context = vm.createContext({
        exports, storedData: cold ? {} : clone(previous), isEnabled: !cold && enabled,
        allAccountsData: cold ? {} : { self: clone(previous), friend: clone(other) },
        allAccountsEnabled: cold ? {} : { self: enabled, friend: true },
        cachedOriginalUser: null, cachedFakeUser: null, cachedDataHash: 0,
        _trueOriginalUser: null, _dataVersion: 0, _cachedMyId: active,
        LS_KEY_DATA: "data", LS_KEY_ENABLED: "enabled", LS_ALL_DATA: "all-data", LS_ALL_ENABLED: "all-enabled",
        DS_ALL_DATA: "all-data", DS_ALL_ENABLED: "all-enabled",
        AuthenticationStore: { getId: () => activeId },
        localStorage: { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) },
        DataStore: { set: async (key, value) => { writes.push([key, clone(value)]); } },
        forceAccountPanelRerender: () => { renders++; },
        readSharedProfileMessage: () => shared,
        showToast: (...args) => { toasts.push(args); },
        Toasts: { Type: { SUCCESS: "success" } }, t: value => value
    });
    vm.runInContext(code, context);
    const realUser = { id: "self", username: "Real", globalName: "Real name", publicFlags: 0 };
    return {
        api: exports, records, writes, toasts, context, realUser,
        render: () => exports.fakeCurrentUser.call({ _forceNative: false }, realUser),
        snapshot: () => clone({ data: context.storedData, enabled: context.isEnabled,
            accounts: context.allAccountsData, accountEnabled: context.allAccountsEnabled }),
        copyShared(data) { shared = data; return exports.copySharedProfile({ author: { id: "friend" } }); },
        switchTo(id) { activeId = id; context._cachedMyId = id; exports.syncCurrentUserData(); },
        renders: () => renders
    };
}

test("copying profiles refreshes the actual cached current-user view immediately", () => {
    const state = setup();
    const first = state.render();
    assert.equal(first.username, "Previous");
    assert.equal(state.render(), first);
    state.api.applyCopiedProfile("friend", { ...copied });
    const second = state.render();
    assert.equal(second.username, "Copied");
    assert.equal(second.globalName, "Copied name");
    assert.equal(second.publicFlags, 512);
    assert.notEqual(second, first);
    state.api.applyCopiedProfile("friend", { ...copied, username: "Copied again", badgeFlags: 131072 });
    const third = state.render();
    assert.equal(third.username, "Copied again");
    assert.equal(third.publicFlags, 131072);
    assert.notEqual(third, second);
    assert.equal(state.realUser.username, "Real");
    assert.equal(state.realUser.publicFlags, 0);
});

test("copying saves the active account and preserves the source account in both storage paths", () => {
    const state = setup({ enabled: false });
    state.api.applyCopiedProfile("friend", { ...copied });
    const expected = { ...copied, copiedUserId: "friend" };
    const snapshot = state.snapshot();
    assert.equal(snapshot.accountEnabled.self, true);
    assert.deepEqual(snapshot.accounts.self, expected);
    assert.deepEqual(snapshot.accounts.friend, other);
    assert.equal(snapshot.accountEnabled.friend, true);
    assert.deepEqual(JSON.parse(state.records.get("all-data")).self, expected);
    assert.deepEqual(JSON.parse(state.records.get("all-data")).friend, other);
    assert.equal(JSON.parse(state.records.get("all-enabled")).self, true);
    assert.deepEqual(state.writes.findLast(([key]) => key === "all-data")[1].self, expected);
    assert.equal(state.writes.findLast(([key]) => key === "all-enabled")[1].self, true);
    assert.deepEqual(JSON.parse(state.records.get("data")), expected);
    assert.equal(state.records.get("enabled"), "1");
    assert.equal(state.renders(), 1);
});

test("a copied profile survives account switching and a new session", () => {
    const state = setup();
    state.api.applyCopiedProfile("friend", { ...copied });
    state.switchTo("friend");
    assert.deepEqual(state.snapshot().data, other);
    state.switchTo("self");
    assert.equal(state.snapshot().data.username, "Copied");
    const restarted = setup({ storage: state.records, cold: true });
    restarted.api.loadDataSync();
    assert.equal(restarted.snapshot().data.username, "Copied");
    assert.equal(restarted.snapshot().data.copiedUserId, "friend");
    assert.equal(restarted.snapshot().enabled, true);
    assert.deepEqual(restarted.snapshot().accounts.friend, other);
});

test("copying a shared profile leaves the received profile immutable", () => {
    const state = setup();
    const received = Object.freeze({ ...copied });
    state.copyShared(received);
    assert.deepEqual(received, copied);
    assert.equal(received.copiedUserId, undefined);
    assert.equal(state.snapshot().data.copiedUserId, "friend");
    assert.deepEqual(state.toasts, [["Profile copied", "success"]]);
});

test("copying without an active account cannot alter storage or announce success", () => {
    const state = setup({ active: null });
    const before = state.snapshot();
    const storageBefore = Array.from(state.records);
    state.copyShared(Object.freeze({ ...copied }));
    assert.deepEqual(state.snapshot(), before);
    assert.deepEqual(Array.from(state.records), storageBefore);
    assert.equal(state.writes.length, 0);
    assert.equal(state.toasts.length, 0);
    assert.equal(state.renders(), 0);
});

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

const entry = fileURLToPath(new URL("../../src/moggcordplugins/multiInstance/index.tsx", import.meta.url));
const bundled = build({
    entryPoints: [entry], bundle: true, write: false, format: "cjs", platform: "neutral",
    loader: { ".css": "empty" }, jsx: "transform",
    plugins: [{ name: "stubs", setup: b => b.onResolve({ filter: /^@/ }, ({ path }) => ({ path, external: true })) }],
}).then(r => r.outputFiles[0].text);

// Discord's account switch function, its auth actions and its token store, as far as the switch uses them
async function load({ discordTokens = {}, discordSwitchFound = true, switcherUsers = [] } = {}) {
    const calls = [];
    let current = "me";
    const discordSwitch = async id => {
        calls.push(["discord", id]);
        if (discordTokens[id]) current = id;
    };
    const auth = {
        switchAccountToken: async token => {
            calls.push(["token", token]);
            const id = Object.keys(discordTokens).find(k => discordTokens[k] === token) ?? token.replace("token-", "");
            current = id;
        },
        loginToken() { },
    };
    const props = {
        "getToken,encryptAndStoreTokens": { getToken: id => id == null ? discordTokens[current] : discordTokens[id], encryptAndStoreTokens() { } },
        "switchAccountToken,loginToken": auth,
    };
    const imports = {
        "@api/HeaderBar": { HeaderBarButton: () => null },
        "@api/Settings": { definePluginSettings: () => ({ withPrivateSettings: () => ({ store: {}, plain: {} }) }) },
        "@components/Button": {}, "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@api/index": { DataStore: { get: async () => undefined, set: async () => { } } },
        "@utils/i18n": { t: text => text },
        "@utils/css": { classNameFactory: () => () => "" },
        "@utils/Logger": { Logger: class { error() { } } },
        "@utils/react": {},
        "@utils/types": { __esModule: true, default: plugin => plugin, OptionType: {} },
        "@webpack": {
            findByCode: (...code) => {
                assert.equal(JSON.stringify(code), '["MULTI_ACCOUNT_SWITCH_START",".switchAccountToken("]');
                return discordSwitchFound ? discordSwitch : null;
            },
            findByProps: (...names) => props[names.join()] ?? null,
            findStoreLazy: () => ({ getUsers: () => switcherUsers }),
        },
        "@webpack/common": {
            React: { createElement: () => null },
            UserStore: { getCurrentUser: () => ({ id: current }) },
        },
    };
    const module = { exports: {} };
    vm.runInNewContext(await bundled, {
        module, exports: module.exports, setTimeout, console,
        VencordNative: { pluginHelpers: { MultiInstance: {} } },
        window: { location: { href: "https://discord.com/channels/@me" }, localStorage: { setItem() { } } },
        location: { reload: () => calls.push(["reload"]) },
        require: name => {
            assert(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
            return imports[name];
        },
    });
    return { switchAccount: module.exports.switchAccount, getAccounts: module.exports.getAccounts, calls };
}

const account = (id, { token = "", isNative = true } = {}) => ({ token, isNative, user: { id, username: id, avatarUrl: "" } });

test("Quick switch to an account in Discord's switcher uses Discord's own switch", async () => {
    const { switchAccount, calls } = await load({ discordTokens: { alt: "token-alt" } });
    assert.equal(await switchAccount(account("alt", { token: "token-alt" })), true);
    assert.equal(JSON.stringify(calls), '[["discord","alt"]]');
});

test("Quick switch to an account from TokenImporter logs in with its token, without reloading", async () => {
    const { switchAccount, calls } = await load();
    assert.equal(await switchAccount(account("saved", { token: "token-saved", isNative: false })), true);
    assert.equal(JSON.stringify(calls), '[["token","token-saved"]]');
});

test("Quick switch logs in with Discord's token when its switch function can't be found", async () => {
    const { switchAccount, calls } = await load({ discordTokens: { alt: "token-alt" }, discordSwitchFound: false });
    assert.equal(await switchAccount(account("alt", { token: "token-alt" })), true);
    assert.equal(JSON.stringify(calls), '[["token","token-alt"]]');
});

test("Quick switch to a logged out account fails at once", async () => {
    const { switchAccount, calls } = await load();
    const started = Date.now();
    assert.equal(await switchAccount(account("gone")), false);
    assert.ok(Date.now() - started < 1000);
    assert.deepEqual(calls, []);
});

test("The accounts come from Discord's switcher and TokenImporter, without the current one", async () => {
    const { getAccounts } = await load({
        discordTokens: { 1: "token-1", 2: "old-token-2" },
        switcherUsers: [
            { id: "1", username: "anna", avatar: "hash", discriminator: "0", tokenStatus: 2 },
            { id: "2", username: "bea", avatar: null, discriminator: "0", tokenStatus: 0 },
            { id: "9", username: "me", avatar: null, discriminator: "0", tokenStatus: 2 },
        ],
    });
    const imported = [
        { id: "1", username: "anna", token: "stale-1", avatar: "" },
        { id: "2", username: "bea", token: "new-token-2", avatar: "" },
        { id: "3", username: "cleo", token: "token-3", avatar: "https://cdn.discordapp.com/embed/avatars/3.png" },
        { id: "9", username: "me", token: "token-9", avatar: "" },
    ];
    const accounts = [...getAccounts(imported, "9").values()];
    assert.equal(JSON.stringify(accounts.map(({ user, token, isNative }) => [user.id, token, isNative])), '[["1","token-1",true],["2","new-token-2",true],["3","token-3",false]]');
    assert.equal(accounts[0].user.avatarUrl, "https://cdn.discordapp.com/avatars/1/hash.webp?size=128");
    assert.equal(accounts[1].user.avatarUrl, "https://cdn.discordapp.com/embed/avatars/0.png");
});

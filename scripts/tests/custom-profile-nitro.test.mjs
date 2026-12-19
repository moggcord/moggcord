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

const FUNCTIONS = ["hasRealNitro", "boostSinceDate", "customServerAvatar", "patchServerAvatars", "unpatchServerAvatars"];
const VARIABLES = ["profileDataFor", "serverAvatarOriginals"];
const METHODS = ["fakeCurrentUser", "hookUserProfile", "patchBannerUrl"];

// Custom Profile's code for real and simulated Nitro, run against a stand-in Discord
async function load(context) {
    const source = await readFile("src/moggcordplugins/customProfile/index.tsx", "utf8");
    const file = ts.createSourceFile("customProfile.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const parts = [];
    for (const node of file.statements) {
        if (ts.isFunctionDeclaration(node) && FUNCTIONS.includes(node.name?.text)) parts.push(node.getText(file));
        if (ts.isVariableStatement(node) && node.declarationList.declarations.some(d => VARIABLES.includes(d.name.getText(file)))) parts.push(node.getText(file));
    }
    let methods = [];
    file.forEachChild(function visit(node) {
        if (ts.isMethodDeclaration(node) && METHODS.includes(node.name.getText(file))) methods.push(node.getText(file));
        node.forEachChild(visit);
    });
    assert.equal(parts.length, FUNCTIONS.length + VARIABLES.length);
    assert.equal(methods.length, METHODS.length);
    const { code } = await transform(parts.join("\n") + "\nexport const plugin = {" + methods.join(",\n") + "};\nexport { customServerAvatar, patchServerAvatars, unpatchServerAvatars, hasRealNitro };",
        { loader: "tsx", format: "cjs" });
    const module = { exports: {} };
    const state = {
        storedData: {}, isEnabled: true, _trueOriginalUser: null, cachedOriginalUser: null, cachedFakeUser: null,
        cachedDataHash: 0, _dataVersion: 1, _forceNative: false,
        isMe: id => id === "me", getOthersProfile: id => context.shared?.[id] ?? null,
        nitroSinceDate: () => new Date(2020, 0, 1), BOOST_MONTHS: [1, 2], avatarDecoration: a => ({ asset: a }),
        _profileCache: new WeakMap(),
        virtualMerge: (a, b) => ({ ...a, ...b }),
        UserStore: { getCurrentUser: () => context.me },
        IconUtils: context.icons,
        ...context.state,
    };
    vm.runInNewContext(code, { module, exports: module.exports, Map, WeakMap, Date, Object, Reflect, ...state });
    return module.exports;
}

test("a real Nitro account keeps Nitro with Simulate Nitro off, so Discord still draws the custom banner and colors", async () => {
    const me = { id: "me", username: "real", premiumType: 2, premiumSince: "2021-01-01", publicFlags: 0 };
    const { plugin, hasRealNitro } = await load({ me, state: { storedData: { nitro: false, banner: "https://cdn/b.png", accentColor: 0xff0000, badgeFlags: 0 } } });
    const fake = plugin.fakeCurrentUser(me);
    assert.equal(fake.premiumType, 2, "Discord isn't told the account has no Nitro");
    assert.equal(hasRealNitro(), true);

    const profile = { userId: "me", premiumType: 2, premiumSince: "2021-01-01", themeColors: [1, 2], publicFlags: 0 };
    const shown = plugin.hookUserProfile(profile, { nitro: false, banner: "https://cdn/b.png", accentColor: 0xff0000, accentColor2: 0x00ff00, badgeFlags: 0 });
    assert.equal(shown.premiumType, 2);
    assert.equal(shown.premiumSince, "2021-01-01");
    assert.equal(JSON.stringify(shown.themeColors), JSON.stringify([0xff0000, 0x00ff00]));
    assert.equal(plugin.patchBannerUrl({ displayProfile: { userId: "me" } }), "https://cdn/b.png");
});

test("without any Nitro, the banner and colors still need Simulate Nitro", async () => {
    const me = { id: "me", username: "real", premiumType: 0, publicFlags: 0 };
    const { plugin, hasRealNitro } = await load({ me, state: { storedData: { banner: "https://cdn/b.png", accentColor: 5 } } });
    plugin.fakeCurrentUser(me);
    assert.equal(hasRealNitro(), false);
    assert.equal(plugin.patchBannerUrl({ displayProfile: { userId: "me" } }), null);
    const shown = plugin.hookUserProfile({ userId: "me", premiumType: 0 }, { accentColor: 5, badgeFlags: 0 });
    assert.equal(shown.themeColors, undefined);
    assert.equal(shown.premiumType, 0);

    const simulated = plugin.hookUserProfile({ userId: "me", premiumType: 0 }, { nitro: true, accentColor: 5 });
    assert.equal(simulated.premiumType, 2);
    assert.equal(JSON.stringify(simulated.themeColors), "[5,5]");
});

test("a server avatar shows the custom avatar instead, for you and for shared profiles", async () => {
    const icons = {
        getGuildMemberAvatarURLSimple: ({ userId }) => `server:${userId}`,
        getGuildMemberAvatarURL: member => member ? `server:${member.userId}` : null,
    };
    const originals = { ...icons };
    const { patchServerAvatars, unpatchServerAvatars } = await load({
        me: { id: "me" }, icons,
        shared: { friend: { avatar: "https://cdn/friend.png" } },
        state: { storedData: { avatar: "https://cdn/me.png" } },
    });
    patchServerAvatars();
    assert.equal(icons.getGuildMemberAvatarURLSimple({ userId: "me", guildId: "g", avatar: "a" }), "https://cdn/me.png");
    assert.equal(icons.getGuildMemberAvatarURL({ userId: "friend", guildId: "g", avatar: "a" }), "https://cdn/friend.png");
    assert.equal(icons.getGuildMemberAvatarURLSimple({ userId: "stranger", guildId: "g", avatar: "a" }), "server:stranger");
    unpatchServerAvatars();
    assert.equal(icons.getGuildMemberAvatarURLSimple, originals.getGuildMemberAvatarURLSimple);
    assert.equal(icons.getGuildMemberAvatarURL, originals.getGuildMemberAvatarURL);
});

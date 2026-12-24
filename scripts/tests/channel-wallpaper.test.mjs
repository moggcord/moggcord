/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { transform } from "esbuild";

const plugin = await transform(await readFile("src/moggcordplugins/channelWallpaper/index.tsx", "utf8"), { loader: "tsx", format: "cjs", jsx: "transform" });
const PREFIX = "\u200b\u200c\u200bNC_WP:";
const channels = {
    dm: { type: 1, recipients: ["friend"] },
    stranger: { type: 1, recipients: ["other"] },
    server: { type: 0 }
};

function setup(store = {}) {
    Object.assign(store, { wallpapers: "{}", syncWithFriends: true, vpsUrl: "", ...store });
    const sent = [], deleted = [];
    const imports = {
        "@api/DataStore": { get: async () => undefined, set: async () => {}, del: async () => {} },
        "@api/Settings": { definePluginSettings: () => ({ store }) },
        "@components/Button": {}, "@components/Heading": {}, "@components/Paragraph": {}, "@utils/modal": {},
        "@utils/constants": { Devs: {} },
        "@utils/discord": { sendMessage: (channelId, { content }) => sent.push(content) },
        "@utils/i18n": { t: text => text },
        "@utils/misc": { parseUrl: url => { try { return new URL(url); } catch { return null; } } },
        "@utils/types": { __esModule: true, default: definition => definition, OptionType: {} },
        "@webpack": { findByPropsLazy: () => ({ deleteMessage: (channelId, id) => deleted.push(id) }), findStoreLazy: () => ({}) },
        "@webpack/common": {
            ChannelStore: { getChannel: id => channels[id] }, RelationshipStore: { isFriend: id => id === "friend" },
            UserStore: { getCurrentUser: () => ({ id: "me" }) }, SelectedChannelStore: { getChannelId: () => null },
            showToast() {}, Toasts: { Type: {} }, React: {}, Menu: {}
        }
    };
    const module = { exports: {} };
    vm.runInNewContext(`${plugin.code}\nmodule.exports.saveWallpaper = saveWallpaper;`, {
        module, exports: module.exports, require: name => imports[name], setTimeout() {}, WebSocket: { OPEN: 1 }
    });
    const receive = (channelId, author, url, id = "1") =>
        module.exports.default.flux.MESSAGE_CREATE({ channelId, message: { id, author: { id: author }, content: PREFIX + url } });
    return { store, sent, deleted, receive, saveWallpaper: module.exports.saveWallpaper, saved: () => JSON.parse(store.wallpapers) };
}

const IMAGE = "https://i.imgur.com/a.png";

test("a wallpaper is only taken from the friend in that direct message", () => {
    const { receive, saved, deleted } = setup();
    receive("server", "friend", IMAGE);
    receive("stranger", "other", IMAGE);
    receive("stranger", "friend", IMAGE);
    assert.deepEqual(saved(), {});
    receive("dm", "friend", IMAGE);
    assert.deepEqual(saved(), { dm: IMAGE });
    assert.deepEqual(deleted, []);
    receive("dm", "me", "DELETE", "2");
    assert.deepEqual(saved(), {});
    assert.deepEqual(deleted, ["2"]);
});

test("addresses of unknown hosts are ignored and never sent", () => {
    const { receive, saved, sent, saveWallpaper } = setup();
    for (const url of ["https://tracker.example/a.png", "http://i.imgur.com/a.png", "https://i.imgur.com.tracker.example/a.png", "javascript:alert(1)"])
        receive("dm", "friend", url);
    assert.deepEqual(saved(), {});

    saveWallpaper("dm", "https://i.pinimg.com/a.png");
    saveWallpaper("server", IMAGE);
    saveWallpaper("stranger", IMAGE);
    assert.deepEqual(sent, []);
    saveWallpaper("dm", IMAGE);
    assert.deepEqual(sent, [PREFIX + IMAGE]);
});

test("nothing is sent with sync turned off", () => {
    const { receive, saved, sent, saveWallpaper } = setup({ syncWithFriends: false });
    receive("dm", "friend", IMAGE);
    assert.deepEqual(saved(), {});
    saveWallpaper("dm", IMAGE);
    assert.deepEqual(sent, []);
    assert.deepEqual(saved(), { dm: IMAGE });
});

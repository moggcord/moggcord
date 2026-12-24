/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { transform } from "esbuild";

const plugin = await transform(await readFile("src/moggcordplugins/antiDeleteMessage/index.ts", "utf8"), { loader: "ts", format: "cjs" });
const wrapper = await transform(await readFile("src/utils/wrapMethod.ts", "utf8"), { loader: "ts", format: "cjs" });

async function setup() {
    let now = 1_000_000, nextId = 0;
    const timers = [], sent = [], toasts = [];
    const wrapModule = { exports: {} };
    vm.runInNewContext(wrapper.code, { module: wrapModule, exports: wrapModule.exports });
    const originalDelete = async () => {};
    const RestAPI = { post: async ({ body }) => { sent.push(body.content); receive(body.content); }, del: originalDelete };
    const imports = {
        "@api/DataStore": { get: async () => undefined, set: async () => {} },
        "@api/Settings": { definePluginSettings: () => ({ store: { enabled: true, dmProtection: false, maxCacheSize: 500, serverBlacklist: "" } }) },
        "@utils/i18n": { t: text => text },
        "@utils/types": { __esModule: true, default: definition => definition, OptionType: {} },
        "@utils/wrapMethod": wrapModule.exports,
        "@webpack/common": { RestAPI, Constants: { Endpoints: { MESSAGES: id => `/channels/${id}/messages` } }, UserStore: { getCurrentUser: () => ({ id: "me" }) }, showToast: text => toasts.push(text), Toasts: { Type: {} } }
    };
    const module = { exports: {} };
    vm.runInNewContext(plugin.code, {
        module, exports: module.exports, require: name => imports[name], console: { warn() {} }, Date: { now: () => now },
        setTimeout: (run, delay) => { timers.push({ run, at: now + delay }); return timers.length; }, clearTimeout() {}
    });
    const { flux, start, stop } = module.exports.default;
    await start();

    let lastId;
    function receive(content) {
        lastId = String(++nextId);
        flux.MESSAGE_CREATE({ guildId: "server", message: { id: lastId, author: { id: "me" }, content, channel_id: "5" } });
    }
    const removed = id => flux.MESSAGE_DELETE({ id, channelId: "5" });
    async function pass(ms) {
        now += ms;
        for (const timer of timers.splice(0)) if (timer.at <= now) await timer.run(); else timers.push(timer);
    }
    return { sent, toasts, RestAPI, originalDelete, stop, receive, removed, pass, last: () => lastId };
}

test("a message a bot keeps deleting is sent again twice and then left alone", async () => {
    const { sent, toasts, receive, removed, pass, last } = await setup();
    receive("hello");
    for (let i = 0; i < 20; i++) {
        removed(last());
        await pass(500);
    }
    assert.deepEqual(sent, ["hello", "hello"]);
    assert.equal(toasts.length, 1);

    await pass(10 * 60_000);
    receive("hello");
    removed(last());
    await pass(500);
    assert.equal(sent.length, 3);
});

test("different texts are limited too", async () => {
    const { sent, receive, removed, pass, last } = await setup();
    for (let i = 0; i < 12; i++) {
        receive(`text ${i}`);
        removed(last());
        await pass(500);
    }
    assert.equal(sent.length, 5);
});

test("messages the user deletes stay deleted, those of others come back", async () => {
    const { sent, RestAPI, originalDelete, stop, receive, removed, pass, last } = await setup();
    receive("typo");
    await RestAPI.del({ url: `/channels/5/messages/${last()}` });
    removed(last());
    receive("keep me");
    await RestAPI.del({ url: `/channels/5/messages/${last()}/reactions/x/@me` });
    removed(last());
    await pass(500);
    assert.deepEqual(sent, ["keep me"]);

    stop();
    assert.equal(RestAPI.del, originalDelete);
});

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { transform } from "esbuild";

const utils = await transform(await readFile("src/plugins/scheduledMessages/utils.ts", "utf8"), { loader: "ts", format: "cjs" });

async function setup(saved) {
    let now = 1_000_000, online = true, knowsChannels = true, answer = Promise.resolve();
    const sent = [], toasts = [], store = { queue: saved };
    let tick;
    const imports = {
        ".": { settings: { store: { showNotifications: true, showPhantomMessages: false, checkIntervalSeconds: 5, maxMessagesPerMinute: 5 } } },
        "@api/DataStore": { get: async () => store.queue, set: async (_key, value) => { store.queue = structuredClone(value); } },
        "@utils/i18n": { t: text => text },
        "@utils/Logger": { Logger: class { info() {} warn() {} error() {} } },
        "@vencord/discord-types/enums": { CloudUploadPlatform: { WEB: 1 } },
        "@webpack/common": {
            ChannelStore: { getChannel: id => knowsChannels ? { id, name: "general", isDM: () => false, isGroupDM: () => false, isMultiUserDM: () => false } : undefined },
            CloudUploader: class {
                on(event, run) { this[event] = run; }
                upload() { this.error(); }
            },
            Constants: { Endpoints: { MESSAGES: id => `/channels/${id}/messages` } },
            FluxDispatcher: { dispatch() {} }, GuildStore: { getGuild: () => null }, SnowflakeUtils: { fromTimestamp: String },
            RestAPI: { post: async ({ body }) => { await answer; if (!online) throw new Error("offline"); sent.push(body.content); } },
            showToast: text => toasts.push(text), Toasts: { Type: {} }
        }
    };
    const module = { exports: {} };
    vm.runInNewContext(utils.code, {
        module, exports: module.exports, require: name => imports[name], Date: { now: () => now }, File: class {}, Uint8Array, atob,
        setInterval: run => { tick = run; return 1; }, clearInterval() {}, setTimeout, clearTimeout
    });
    const api = module.exports;
    await api.loadScheduledMessages();
    const settle = () => new Promise(resolve => setTimeout(resolve, 5));
    return {
        api, sent, toasts, store, settle,
        async pass(ms) { now += ms; tick(); await settle(); },
        connect(value) { online = value; },
        ready(value) { knowsChannels = value; },
        hold() { let release; answer = new Promise(resolve => { release = resolve; }); return release; }
    };
}

const message = (id, extra) => ({ id, channelId: "5", content: `text ${id}`, scheduledTime: 1_000_000, createdAt: 0, ...extra });

test("a message that could not be sent stays in the list and is sent later, once", async () => {
    const { api, sent, toasts, store, settle, pass, connect } = await setup([message("a")]);
    connect(false);
    api.startScheduler();
    await settle();
    assert.equal(store.queue.length, 1);
    assert.equal(toasts.length, 1);

    connect(true);
    await pass(30_000);
    assert.deepEqual(sent, []);
    await pass(30_000);
    await pass(5000);
    assert.deepEqual(sent, ["text a"]);
    assert.equal(store.queue.length, 0);
});

test("a message waits until Discord has loaded its channels", async () => {
    const { api, sent, toasts, settle, pass, ready } = await setup([message("a")]);
    ready(false);
    api.startScheduler();
    await settle();
    assert.equal(toasts.length, 0);
    ready(true);
    await pass(5000);
    assert.deepEqual(sent, ["text a"]);
});

test("a file that did not upload keeps the message back", async () => {
    const { api, sent, store, settle } = await setup([message("a", { attachments: [{ filename: "a.png", type: "image/png", data: "" }] })]);
    api.startScheduler();
    await settle();
    assert.deepEqual(sent, []);
    assert.equal(store.queue.length, 1);
});

test("send now and the timer never send the same message twice", async () => {
    const { api, sent, store, settle, hold } = await setup([message("a")]);
    const release = hold();
    const first = api.sendScheduledMessageNow("a");
    api.startScheduler();
    const second = await api.sendScheduledMessageNow("a");
    release();
    await settle();
    assert.equal((await first).success, true);
    assert.equal(second.success, false);
    assert.deepEqual(sent, ["text a"]);
    assert.equal(store.queue.length, 0);
});

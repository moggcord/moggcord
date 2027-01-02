/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

const tick = () => new Promise(resolve => setImmediate(resolve));
const definePluginSettings = definition => ({
    store: Object.fromEntries(Object.entries(definition).map(([key, { default: value }]) => [key, value])),
});

async function load(path, stubs, globals) {
    const { outputFiles } = await build({
        entryPoints: [fileURLToPath(new URL(`../../src/moggcordplugins/${path}`, import.meta.url))],
        bundle: true, write: false, format: "cjs", platform: "neutral",
        plugins: [{ name: "stubs", setup: b => b.onResolve({ filter: /^@/ }, ({ path }) => ({ path, external: true })) }],
    });
    const module = { exports: {} };
    const defaults = {
        "@api/Settings": { definePluginSettings },
        "@utils/i18n": { t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]) },
        "@utils/Logger": { Logger: class { error() { } } },
        "@utils/types": { __esModule: true, default: plugin => plugin, OptionType: {}, makeRange: () => [] },
    };
    vm.runInNewContext(outputFiles[0].text, { module, exports: module.exports, require: name => stubs[name] ?? defaults[name] ?? {}, ...globals });
    return module.exports;
}

async function massMention({ allowed = true, members = ["me", "a", "b", "bot", "c"], fail = false } = {}) {
    const state = { allowed, sent: [], replies: [], waits: [], user: "me", sleepers: [] };
    const channel = { id: "channel", guild_id: "guild" };
    const { default: plugin } = await load("massMention/index.ts", {
        "@api/Commands": {
            ApplicationCommandInputType: {}, ApplicationCommandOptionType: {},
            findOption: (options, name, fallback) => options[name] ?? fallback,
            sendBotMessage: (_, { content }) => state.replies.push(content),
        },
        "@utils/discord": { sendMessage: async (_, { content }) => { if (fail) throw new Error("no"); state.sent.push(content); } },
        "@utils/misc": { sleep: ms => { state.waits.push(ms); return new Promise(resolve => state.sleepers.push(resolve)); } },
        "@webpack/common": {
            ChannelStore: { getChannel: () => channel },
            GuildMemberStore: { getMemberIds: () => members },
            PermissionsBits: { MENTION_EVERYONE: 1n },
            PermissionStore: { can: () => state.allowed },
            UserStore: { getCurrentUser: () => ({ id: state.user }), getUser: id => ({ bot: id === "bot" }) },
        },
    });
    const [start, stop] = plugin.commands;
    return {
        state, plugin,
        start: (options, at = channel) => start.execute(options, { channel: at }),
        stop: () => stop.execute({}, { channel }),
        next: async () => { state.sleepers.shift()(); await tick(); },
    };
}

test("MassMention leaves out yourself and bots and waits between messages", async () => {
    const run = await massMention();
    run.start({ mentions_per_message: 2 });
    await tick();
    assert.deepEqual(run.state.sent, ["<@a> <@b>"]);
    assert.deepEqual(run.state.waits, [5000]);
    await run.next();
    assert.deepEqual(run.state.sent, ["<@a> <@b>", "<@c>"]);
    assert.equal(run.state.replies.at(-1), "Mentioned 3 of 3 people.");
});

test("MassMention needs the permission for @everyone, at the start and before every message", async () => {
    const refused = await massMention({ allowed: false });
    refused.start({ mentions_per_message: 2 });
    await tick();
    assert.deepEqual(refused.state.sent, []);

    const revoked = await massMention();
    revoked.start({ mentions_per_message: 1 });
    await tick();
    revoked.state.allowed = false;
    await revoked.next();
    assert.deepEqual(revoked.state.sent, ["<@a>"]);

    const direct = await massMention();
    direct.start({ mentions_per_message: 2 }, { id: "dm", guild_id: null });
    await tick();
    assert.deepEqual(direct.state.sent, []);
});

test("MassMention keeps to its limits", async () => {
    const members = Array.from({ length: 200 }, (_, i) => `u${i}`);
    const many = await massMention({ members });
    many.start({ mentions_per_message: 500 });
    await tick();
    assert.equal(many.state.sent[0].split(" ").length, 50);
    many.start({ mentions_per_message: 1 });
    await tick();
    assert.equal(many.state.sent.length, 1);

    const few = await massMention({ members });
    few.start({ mentions_per_message: 5, total_mentions: 3 });
    await tick();
    assert.deepEqual(few.state.sent, ["<@u0> <@u1> <@u2>"]);
});

test("MassMention stops on its command, when it is turned off, after an account switch and on errors", async () => {
    for (const stop of [run => run.stop(), run => run.plugin.stop(), run => { run.state.user = "other"; }]) {
        const run = await massMention();
        run.start({ mentions_per_message: 1 });
        await tick();
        stop(run);
        await run.next();
        assert.deepEqual(run.state.sent, ["<@a>"]);
    }

    const failing = await massMention({ fail: true });
    failing.start({ mentions_per_message: 1 });
    await tick();
    assert.equal(failing.state.replies.at(-1), "Mentioned 0 of 3 people.");
    assert.deepEqual(failing.state.waits, []);
});

test("StatusCycler goes through the lines and brings the old status back", async () => {
    const updates = [];
    const old = { text: "old" };
    let show, interval;
    const { default: plugin, parseStatus } = await load("statusCycler/index.tsx", {
        "@api/UserSettings": { getUserSettingLazy: () => ({ getSetting: () => old, updateSetting: async status => void updates.push(status) }) },
    }, { setInterval: (callback, ms) => { show = callback; interval = ms; }, clearInterval() { } });

    const parsed = line => ({ ...parseStatus(line) });
    assert.deepEqual(parsed("👩‍💻 coding"), { text: "coding", emojiId: "0", emojiName: "👩‍💻" });
    assert.deepEqual(parsed("🇩🇪 hallo"), { text: "hallo", emojiId: "0", emojiName: "🇩🇪" });
    assert.deepEqual(parsed("<a:wave:123> hi"), { text: "hi", emojiId: "123", emojiName: "wave" });
    assert.deepEqual(parsed("7 days"), { text: "7 days", emojiId: "0", emojiName: "" });
    assert.equal(parsed("x".repeat(500)).text.length, 128);

    plugin.start();
    assert.deepEqual(updates, []);
    plugin.stop();
    assert.deepEqual(updates, []);

    plugin.settings.store.statuses = "one\n\n two ";
    plugin.settings.store.rotationInterval = 1;
    plugin.start();
    show();
    show();
    plugin.stop();
    assert.deepEqual(updates.map(({ text }) => text), ["one", "two", "one", "old"]);
    assert.equal(interval, 10_000);
});

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const guild = { id: "900", name: "Lena's server" }, otherGuild = { id: "901", name: "Second server" };
const me = "1", talk = "100", music = "101", locked = "102", elsewhere = "200";
const MOVE_MEMBERS = 1n << 24n;

async function compile(file) {
    const { outputFiles } = await build({
        entryPoints: [file], bundle: true, write: false, platform: "node", format: "cjs", jsxFactory: "createElement",
        external: ["@api/*", "@utils/constants", "@utils/discord", "@utils/Logger", "@utils/misc", "@utils/types", "@webpack/common"]
    });
    return outputFiles[0].text;
}

const [plugin, channelTools] = await Promise.all(["src/moggcordplugins/disconnectAllVoice/index.tsx", "src/plugins/voiceChatUtils/index.tsx"].map(compile));

function start(code, { people = {}, rights = [guild.id, talk, music], answer = () => ({ status: 200 }), latency = 0, shownFor = 0 } = {}) {
    let now = 1_000_000, account = me, lastTimer = 0;
    const requests = [], toasts = [], dialogs = [], timers = new Map();
    const channels = new Map([[talk, guild], [music, guild], [locked, guild], [elsewhere, otherGuild]].map(([id, { id: guild_id }]) => [id, { id, guild_id, type: 2, name: id }]));
    const voice = new Map();
    const join = (userId, channelId) => voice.set(userId, { userId, channelId });
    Object.entries(people).forEach(([userId, channelId]) => join(userId, channelId));
    const states = id => Object.fromEntries([...voice].filter(([, { channelId }]) => channels.get(channelId).guild_id === id));

    const discord = {
        Alerts: { show: dialog => dialogs.push(dialog) },
        ChannelStore: { getChannel: id => channels.get(id) },
        GuildChannelStore: { getChannels: () => ({ VOCAL: [] }) },
        Menu: { MenuGroup: "group", MenuItem: "item" },
        PermissionsBits: { MOVE_MEMBERS },
        PermissionStore: { can: (permission, { id }) => { assert.equal(permission, MOVE_MEMBERS); return rights.includes(id); } },
        RestAPI: { patch: async request => {
            const [, guildId, userId] = /^\/guilds\/(\d+)\/members\/(\d+)$/.exec(request.url);
            const sent = { guildId, userId, body: request.body, at: now, account };
            requests.push(sent);
            const reply = { headers: {}, ...answer(sent, requests.length) };
            sent.status = reply.status;
            if (latency) await wait(latency);
            if (reply.status >= 400 || !reply.status) throw reply;
            const state = voice.get(userId), leave = () => voice.get(userId) === state && voice.delete(userId);
            if (shownFor) timer(leave, shownFor); else leave();
            return reply;
        } },
        showToast: (text, type) => toasts.push({ text, type }),
        Toasts: { Type: { SUCCESS: "success", FAILURE: "failure" } },
        UserStore: { getCurrentUser: () => account && { id: account } },
        VoiceStateStore: { getVoiceStates: states, getVoiceState: (id, userId) => states(id)[userId], getVoiceStatesForChannel: id => Object.fromEntries(Object.entries(states(channels.get(id).guild_id)).filter(([, state]) => state.channelId === id)) }
    };
    const wait = ms => new Promise(resolve => timer(resolve, ms));
    const timer = (run, ms) => { timers.set(++lastTimer, { run, at: now + ms }); return lastTimer; };
    const mocks = {
        "@webpack/common": discord,
        "@api/Settings": { definePluginSettings: settings => ({ store: Object.fromEntries(Object.entries(settings).map(([name, { default: value }]) => [name, value])) }) },
        "@utils/constants": { Devs: {}, EquicordDevs: {} },
        "@utils/discord": {},
        "@utils/Logger": { Logger: class { error() { } } },
        "@utils/misc": { sleep: wait },
        "@utils/types": { __esModule: true, default: definition => definition, makeRange: () => [], OptionType: {} }
    };
    const module = { exports: {} };
    vm.runInNewContext(code, {
        module, exports: module.exports, console,
        require: name => { assert(name in mocks, `unexpected import ${name}`); return mocks[name]; },
        createElement: (type, props, ...children) => ({ type, ...props, children: children.flat() }),
        Date: { now: () => now }, setTimeout: timer, clearTimeout: id => timers.delete(id)
    });
    const definition = module.exports.default;

    const settle = () => new Promise(resolve => setImmediate(resolve));
    /** Lets time pass, timer by timer */
    async function pass(ms) {
        const until = now + ms;
        await settle();
        while (true) {
            const next = [...timers].filter(([, { at }]) => at <= until).sort(([, a], [, b]) => a.at - b.at)[0];
            if (!next) break;
            timers.delete(next[0]);
            now = Math.max(now, next[1].at);
            next[1].run();
            await settle();
        }
        now = until;
    }
    function menu(props = { guild }, name = "guild-context") {
        const children = [{ type: "group", id: "first" }, { type: "group", id: "last" }];
        definition.contextMenus[name](children, props);
        return { children, item: children.flatMap(child => child.type === "item" ? [child] : child.children ?? [])[0] };
    }
    async function confirm(server = guild) {
        menu({ guild: server }).item.action();
        dialogs.at(-1).onConfirm();
        await settle();
    }
    return { after: timer, asleep: ms => now += ms, join, definition, menu, confirm, pass, requests, toasts, dialogs, voice, timers, switchAccount: id => account = id };
}

const crowd = (count, channel = talk) => Object.fromEntries(Array.from({ length: count }, (_, index) => [String(1000 + index), channel]));

/** Discord lets a number of requests through and then none until the window is over */
function limited({ perWindow = 10, windowMs = 10_000, headers = true } = {}) {
    let used = 0, opened = -Infinity, refused = 0;
    const answer = ({ at }) => {
        if (at - opened >= windowMs) { opened = at; used = 0; }
        const left = (opened + windowMs - at) / 1000;
        if (used === perWindow) { refused++; return { status: 429, body: { retry_after: left } }; }
        used++;
        return { status: 200, headers: headers ? { "x-ratelimit-remaining": String(perWindow - used), "x-ratelimit-reset-after": String(left) } : {} };
    };
    return { answer, refused: () => refused };
}

test("the server menu offers it to people who may move members, and only there", () => {
    const { menu } = start(plugin, { people: { [me]: talk, 2: talk, 3: music } });
    const { children, item } = menu();
    assert.equal(item.label, "Disconnect All Voice");
    assert.equal(item.color, "danger");
    assert.equal(item.disabled, false);
    assert.deepEqual(children.map(child => child.id ?? "ours"), ["first", "ours", "last"], "not next to Discord's last entry");

    assert.equal(start(plugin, { people: { [me]: talk } }).menu().item.disabled, true, "alone in the call");
    assert.equal(start(plugin).menu().item.disabled, true, "nobody in a call");
    assert.equal(start(plugin, { people: { 2: talk }, rights: [] }).menu().item, undefined, "no right to move members");
    assert.equal(start(plugin, { people: { 2: talk, 3: music }, rights: [music] }).menu().item.disabled, false, "the right in one channel is enough");
    assert.equal(start(plugin).menu({}).item, undefined, "a menu without a server");
});

test("asks first, then everyone in every voice channel is out except you", async () => {
    const { confirm, dialogs, menu, pass, requests, toasts, voice } = start(plugin, { people: { [me]: talk, 2: talk, 3: talk, 4: music, 5: locked, 6: elsewhere } });
    menu().item.action();
    assert.equal(requests.length, 0);
    assert.match(dialogs[0].body, /Lena's server\. Connected right now: 3$/);

    await confirm();
    await pass(5000);
    assert.deepEqual(requests.map(({ userId }) => userId), ["2", "3", "4"]);
    for (const { body, guildId } of requests) assert.deepEqual({ ...body, guildId }, { channel_id: null, guildId: guild.id });
    assert.deepEqual([...voice.keys()].sort(), [me, "5", "6"], "you, a channel without the right and another server");
    assert.deepEqual(toasts, [{ text: "Disconnected: 3", type: "success" }]);
    assert.equal(menu().item.label, "Disconnect All Voice");
});

for (const headers of [true, false]) test(`a crowd is out completely even though Discord slows it down (${headers ? "announced" : "without a warning"})`, async () => {
    const limit = limited({ headers });
    const { confirm, menu, pass, requests, toasts, voice } = start(plugin, { people: { [me]: talk, ...crowd(45) }, answer: limit.answer });
    await confirm();
    await pass(1000);
    assert.equal(voice.size - 1, 35);
    assert.equal(menu().item.label, "Stop disconnecting (35 left)");
    const sent = requests.length;
    await pass(8000);
    assert.equal(requests.length, sent, "nothing is sent while Discord wants a break");

    await pass(60_000);
    assert.deepEqual([...voice.keys()], [me]);
    assert.equal(limit.refused(), headers ? 0 : 4, "never asks again before the break is over");
    requests.forEach(({ status, userId }, index) => status === 429 && assert.equal(requests[index + 1].userId, userId, "goes on with the same person"));
    assert.equal(toasts.filter(({ text }) => text.startsWith("Discord limits")).length, 1);
    assert.deepEqual(toasts.at(-1), { text: "Disconnected: 45", type: "success" });
});

test("a whole group goes out at once instead of one after another", async () => {
    const { confirm, pass, requests, voice } = start(plugin, { people: crowd(10), latency: 150 });
    await confirm();
    assert.equal(requests.length, 10);
    await pass(200);
    assert.equal(voice.size, 0);
});

test("it is as fast as Discord allows and learns how many go out at once", async () => {
    const unlimited = start(plugin, { people: crowd(200), latency: 100 });
    await unlimited.confirm();
    await unlimited.pass(5000);
    assert.equal(unlimited.voice.size, 0, "one after another would take 20 seconds");

    const limit = limited({ perWindow: 5 });
    const strict = start(plugin, { people: crowd(20), answer: limit.answer, latency: 100 });
    await strict.confirm();
    await strict.pass(33_000);
    assert.equal(strict.voice.size, 0, "five every ten seconds");
    assert.equal(limit.refused(), 5, "too many only once");

    const generous = limited({ perWindow: 25, headers: false });
    const { confirm, pass, voice } = start(plugin, { people: crowd(75), answer: generous.answer, latency: 100 });
    await confirm();
    await pass(25_000);
    assert.equal(voice.size, 0, "25 every ten seconds");
    assert(generous.refused() <= 12, `asked too early ${generous.refused()} times`);
});

test("whoever joins in the meantime or comes right back is out as well, but nobody is chased forever", async () => {
    const { after, confirm, join, pass, requests, voice } = start(plugin, {
        people: { 2: talk, 3: talk, 4: talk },
        answer: ({ userId }, count) => {
            if (count === 1) join("5", music);
            if (userId === "3") after(() => join("3", talk), 300);
            return { status: 200 };
        }
    });
    await confirm();
    await pass(60_000);
    assert.deepEqual(requests.map(({ userId }) => userId).sort(), ["2", "3", "3", "4", "5"]);
    assert.deepEqual([...voice.keys()], ["3"], "3 comes back every time");
});

test("nobody is asked for twice while Discord still shows them, only whoever really came back", async () => {
    const { after, confirm, join, menu, pass, requests, toasts } = start(plugin, {
        people: crowd(25), latency: 100, shownFor: 30_000,
        answer: ({ userId }, count) => {
            if (userId === "1003" && count < 25) after(() => join("1003", music), 200);
            return { status: 200 };
        }
    });
    await confirm();
    await pass(150);
    assert.equal(menu().item.label, "Stop disconnecting (15 left)");
    await pass(10_000);
    assert.equal(requests.length, 26);
    assert.equal(requests.at(-1).userId, "1003");
    assert.deepEqual(toasts, [{ text: "Disconnected: 25", type: "success" }]);
});

test("whoever left on their own is no failure", async () => {
    const { confirm, pass, requests, toasts, voice } = start(plugin, {
        people: crowd(14),
        answer: ({ userId }) => {
            voice.delete("1012");
            if (userId !== "1013") return { status: 200 };
            voice.delete("1013");
            return { status: 400, body: { code: 40032, message: "Target user is not connected to voice." } };
        }
    });
    await confirm();
    await pass(5000);
    assert(!requests.some(({ userId }) => userId === "1012"), "left while the first group was on its way");
    assert.equal(requests.length, 13);
    assert.deepEqual(toasts, [{ text: "Disconnected: 12", type: "success" }]);
});

test("it can be stopped at any moment, even while Discord wants a break", async () => {
    const { confirm, menu, pass, requests, timers, toasts, voice } = start(plugin, { people: crowd(30), answer: limited().answer });
    await confirm();
    await pass(2000);
    menu().item.action();
    await pass(0);
    assert.deepEqual(toasts.at(-1), { text: "Stopped. Disconnected: 10", type: undefined });
    assert.equal(menu().item.label, "Disconnect All Voice");
    assert.equal(timers.size, 0);
    await pass(60_000);
    assert.equal(requests.length, 10);
    assert.equal(voice.size, 20);
});

test("stopping while a request is on its way doesn't start another break", async () => {
    let stop;
    const { confirm, menu, pass, requests, timers, toasts } = start(plugin, { people: crowd(3), answer: () => { stop(); return { status: 429, body: { retry_after: 9 } }; } });
    stop = () => menu().item.action();
    await confirm();
    await pass(0);
    assert.equal(requests.length, 3);
    assert.equal(timers.size, 0);
    assert.deepEqual(toasts, [{ text: "Stopped. Disconnected: 0", type: undefined }]);
});

test("a few who can't be moved don't stop it, a refusal for everyone does", async () => {
    const missing = { status: 403, body: { code: 50013, message: "Missing Permissions" } };
    const some = start(plugin, { people: crowd(25), answer: ({ userId }) => userId < 1004 ? missing : { status: 200 } });
    await some.confirm();
    await some.pass(5000);
    assert.equal(some.requests.length, 25, "nobody is asked for twice");
    assert.deepEqual(some.toasts, [{ text: "Disconnected: 21, not possible: 4", type: undefined }]);

    const pair = start(plugin, { people: crowd(2), answer: () => missing });
    await pair.confirm();
    await pair.pass(5000);
    assert.deepEqual(pair.toasts, [{ text: "Stopped. Disconnected: 0 (Missing Permissions)", type: "failure" }], "says why nothing happened");

    const lost = start(plugin, { people: crowd(60), answer: (_, count) => ({ ...count > 20 ? missing : { status: 200 }, headers: { "x-ratelimit-remaining": "1" } }) });
    await lost.confirm();
    await lost.pass(60_000);
    assert.equal(lost.requests.length, 23, "the right is gone in the middle of it");
    assert.deepEqual(lost.toasts, [{ text: "Stopped. Disconnected: 20 (Missing Permissions)", type: "failure" }]);

    const all = start(plugin, { people: crowd(50), answer: () => ({ status: 403, body: { code: 60003, message: "Two factor is required for this operation" } }) });
    await all.confirm();
    await all.pass(60_000);
    assert.equal(all.requests.length, 10, "only the first group");
    assert.deepEqual(all.toasts, [{ text: "Stopped. Disconnected: 0 (Two factor is required for this operation)", type: "failure" }]);

    const offline = start(plugin, { people: crowd(50), answer: () => ({}) });
    await offline.confirm();
    await offline.pass(60_000);
    assert.equal(offline.requests.length, 10);
    assert.deepEqual(offline.toasts, [{ text: "Stopped. Disconnected: 0 (Discord doesn't answer)", type: "failure" }]);
});

test("whoever can't be moved in one channel is asked for once more after going to another", async () => {
    const { after, confirm, join, pass, requests, toasts, voice } = start(plugin, {
        people: crowd(4),
        answer: ({ userId }) => {
            if (userId !== "1002" || voice.get(userId).channelId === music) return { status: 200 };
            after(() => join(userId, music), 300);
            return { status: 403, body: { code: 50013, message: "Missing Permissions" } };
        }
    });
    await confirm();
    await pass(5000);
    assert.equal(requests.length, 5);
    assert.deepEqual(toasts, [{ text: "Disconnected: 4", type: "success" }]);
});

test("it doesn't go on minutes later when nobody expects it anymore", async () => {
    const { confirm, pass, requests, toasts } = start(plugin, { people: crowd(5), answer: (_, count) => count < 3 ? { status: 200 } : { status: 429, body: { retry_after: 600 } } });
    await confirm();
    await pass(3_600_000);
    assert.equal(requests.length, 5);
    assert.deepEqual(toasts, [{ text: "Stopped. Disconnected: 2 (Discord wants a longer break)", type: "failure" }]);
});

test("a computer that was asleep doesn't go on where it stopped, because other people may be in the calls by then", async () => {
    const { asleep, confirm, menu, pass, requests, toasts } = start(plugin, { people: crowd(30), answer: limited().answer });
    await confirm();
    await pass(2000);
    asleep(3_600_000);
    await pass(60_000);
    assert.equal(requests.length, 10);
    assert.deepEqual(toasts.at(-1), { text: "Stopped. Disconnected: 10", type: undefined });
    assert.equal(menu().item.label, "Disconnect All Voice");
});

test("another account never carries it on, and neither does a turned off plugin", async () => {
    const switched = start(plugin, { people: crowd(30), answer: limited().answer });
    await switched.confirm();
    await switched.pass(2000);
    switched.switchAccount("7");
    await switched.pass(60_000);
    assert.equal(switched.requests.length, 10);

    const off = start(plugin, { people: crowd(30), answer: limited().answer });
    await off.confirm();
    await off.pass(2000);
    off.definition.stop();
    await off.pass(60_000);
    assert.equal(off.requests.length, 10);
    assert.equal(off.timers.size, 0);
});

test("each server runs on its own and never twice", async () => {
    const { confirm, dialogs, menu, pass, requests } = start(plugin, { people: { ...crowd(12), 6: elsewhere }, rights: [guild.id, talk, otherGuild.id, elsewhere], answer: limited({ perWindow: 5 }).answer });
    await confirm();
    dialogs[0].onConfirm();
    assert.match(menu().item.label, /^Stop/);
    assert.equal(menu({ guild: otherGuild }).item.label, "Disconnect All Voice");
    await pass(60_000);
    assert.equal(requests.filter(({ status }) => status === 200).length, 12);
    assert.equal(requests.length, 17);
    assert(requests.every(({ guildId }) => guildId === guild.id));
});

test("the voice channel tools no longer have a second entry for the server and skip nobody when Discord slows them down", async () => {
    const limit = limited({ perWindow: 3, headers: false });
    const { definition, menu, pass, voice } = start(channelTools, { people: { [me]: talk, ...crowd(8) }, answer: limit.answer });
    assert.deepEqual(Object.keys(definition.contextMenus), ["channel-context"]);
    const tools = menu({ channel: { id: talk, guild_id: guild.id, type: 2 } }, "channel-context").item;
    tools.children.find(({ label }) => label === "Disconnect all").action();
    await pass(120_000);
    assert.deepEqual([...voice.keys()], [me]);
    assert(limit.refused() > 0);
});

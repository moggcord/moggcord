/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { transform } from "esbuild";
import { pluginBundleKind } from "../lib/plugin-bundle.mjs";
import { globPlugins, resolvePluginName } from "../build/common.mjs";

const pluginDirectory = new URL("../../src/moggcordplugins/messageCleaner/", import.meta.url);
const source = await readFile(new URL("index.tsx", pluginDirectory), "utf8");
const { code } = await transform(source, { loader: "tsx", format: "cjs", jsxFactory: "React.createElement" });
const channelId = "1400000000000000100", otherChannelId = "1400000000000000200", selfId = "1400000000000000001";
const fixedNow = Date.parse("2026-12-07T12:00:00Z"), day = 86_400_000;
const message = (number, fields = {}) => ({
    id: String(1400000000000001000n + BigInt(number)), channel_id: channelId,
    author: { id: selfId }, type: 0, timestamp: new Date(fixedNow - 1000).toISOString(), ...fields
});
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

async function setup({ settings: saved = {}, get = async () => ({ body: [] }), del = async () => ({ status: 204 }), dm = new Map() } = {}) {
    let currentUserId = selfId, now = fixedNow, timerId = 0;
    const calls = [], alerts = [], notifications = [], logs = [], writes = [], timers = new Map(), listeners = new Set();
    const channels = new Map([
        [channelId, { id: channelId, name: "Chosen channel", type: 0 }],
        [otherChannelId, { id: otherChannelId, name: "Last active channel", type: 0 }]
    ]);
    let schema, settings;
    const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) };
    const record = (method, implementation) => async request => {
        calls.push({ method, ...request });
        return implementation(request);
    };
    const common = {
        React, Menu: { MenuItem: "MenuItem", MenuSeparator: "MenuSeparator" },
        Alerts: { show: options => { alerts.push(options); } },
        Button: { Colors: { RED: "red" } },
        ChannelStore: { getChannel: id => channels.get(id), getDMFromUserId: id => dm.get(id) },
        UserStore: {
            getCurrentUser: () => currentUserId ? { id: currentUserId } : null,
            addChangeListener: listener => listeners.add(listener), removeChangeListener: listener => listeners.delete(listener)
        },
        SelectedChannelStore: { getChannelId: () => otherChannelId },
        RestAPI: { get: record("GET", get), del: record("DELETE", del) },
        Constants: { Endpoints: { MESSAGES: id => `/channels/${id}/messages`, MESSAGE: (id, messageId) => `/channels/${id}/messages/${messageId}` } },
        showToast: (...args) => { notifications.push(args); },
        Toasts: { Type: { SUCCESS: "success", FAILURE: "failure", MESSAGE: "message" } }
    };
    const imports = {
        "@api/ContextMenu": { findGroupChildrenByChildId: (_, children) => children },
        "@api/Settings": { definePluginSettings: definition => {
            schema = definition;
            const values = { ...Object.fromEntries(Object.entries(definition).map(([key, value]) => [key, value.default])), ...saved };
            settings = new Proxy(values, { set: (target, key, value) => { writes.push([key, value]); target[key] = value; return true; } });
            return { store: settings };
        } },
        "@utils/types": { __esModule: true, default: value => value, OptionType: { BOOLEAN: "boolean", STRING: "string", SLIDER: "slider" } },
        "@utils/Logger": { Logger: class {
            info(...args) { logs.push(["info", ...args]); }
            log(...args) { logs.push(["info", ...args]); }
            warn(...args) { logs.push(["warn", ...args]); }
            error(...args) { logs.push(["error", ...args]); }
            debug(...args) { logs.push(["debug", ...args]); }
        } },
        "@webpack/common": common,
        "@vencord/discord-types/enums": {
            ChannelType: { GUILD_TEXT: 0, DM: 1, GROUP_DM: 3, GUILD_ANNOUNCEMENT: 5, ANNOUNCEMENT_THREAD: 10, PUBLIC_THREAD: 11, PRIVATE_THREAD: 12, GUILD_VOICE: 2, GUILD_STAGE_VOICE: 13 },
            MessageType: { DEFAULT: 0, REPLY: 19 }
        }
    };
    const module = { exports: {} };
    vm.runInNewContext(code, {
        module, exports: module.exports, React,
        require: name => { assert(Object.hasOwn(imports, name), `Unexpected runtime import: ${name}`); return imports[name]; },
        Date: class extends Date { static now() { return now; } },
        setTimeout: (callback, delay = 0) => { const id = ++timerId; timers.set(id, { callback, at: now + delay, delay }); return id; },
        clearTimeout: id => timers.delete(id),
        console: Object.fromEntries(["log", "info", "warn", "error", "debug"].map(level => [level, (...args) => logs.push([level, ...args])]))
    });
    const plugin = module.exports.default;
    plugin.start?.();
    const menu = (kind = "channel-context", props = { channel: channels.get(channelId) }) => {
        const children = [];
        plugin.contextMenus[kind](children, props);
        return children.flat(Infinity).filter(Boolean);
    };
    const findAction = (id, kind, props) => menu(kind, props).find(item => item.props?.id === id)?.props.action;
    const open = (kind, props) => {
        const action = findAction("vc-clean-messages", kind, props);
        assert.equal(typeof action, "function", "the chosen context menu must expose cleanup");
        return action();
    };
    const confirm = () => {
        const options = alerts.at(-1);
        assert.equal(typeof options?.onConfirm, "function", "cleanup must require an explicit confirmation");
        return options.onConfirm();
    };
    const busy = () => !!findAction("vc-stop-cleaning");
    const advance = async milliseconds => {
        const until = now + milliseconds;
        for (let count = 0; count < 500; count++) {
            const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
            if (!next || next[1].at > until) { now = until; await tick(); return; }
            now = next[1].at; timers.delete(next[0]); next[1].callback(); await tick();
        }
        assert.fail("Cleanup scheduled too many timers without stopping");
    };
    const drain = async () => {
        for (let count = 0; count < 100; count++) {
            await tick();
            if (!busy() && timers.size === 0) return;
            if (timers.size) await advance(Math.min(...[...timers.values()].map(timer => timer.at)) - now);
        }
        assert.fail("Cleanup did not finish within bounded simulated requests");
    };
    return {
        plugin, schema, settings, writes, calls, alerts, notifications, logs, channels, timers,
        open, confirm, busy, menu, drain, advance,
        switchUser: id => { currentUserId = id; for (const listener of listeners) listener(); },
        stop: () => { const action = findAction("vc-stop-cleaning"); assert.equal(typeof action, "function"); action(); },
        async begin(kind, props) { open(kind, props); confirm(); await tick(); }
    };
}

const deletes = f => f.calls.filter(call => call.method === "DELETE").map(call => call.url);
const feedback = f => [...f.notifications.map(args => args.join(" ")), ...f.logs.map(args => args.join(" "))].join("\n");
const requestURL = request => {
    const url = new URL(request.url, "https://discord.test");
    for (const [name, value] of Object.entries(request.query ?? {})) url.searchParams.set(name, value);
    return url.pathname + url.search;
};
const assertNotCompleted = f => {
    assert(!f.notifications.some(args => args[1] === "success"), "an incomplete cleanup must not emit a success notification");
    assert.doesNotMatch(feedback(f), /Cleanup complete|Cleanup finished|No more messages/i);
};

test("MessageCleaner retains upstream attribution and is available in the full renderer catalog as an optional plugin", async () => {
    assert(source.startsWith('/*\n * Vencord, a Discord client mod\n * Copyright (c) 2025 Vendicated and contributors\n * SPDX-License-Identifier: GPL-3.0-or-later\n */'.replaceAll("\n", source.includes("\r\n") ? "\r\n" : "\n")));
    const f = await setup();
    assert.equal(f.plugin.name, "MessageCleaner");
    assert.deepEqual(Array.from(f.plugin.dependencies), ["ContextMenuAPI"]);
    assert.equal(pluginBundleKind("moggcordplugins", "messageCleaner"), "optional");
    const folder = (await readdir(new URL("../", pluginDirectory), { withFileTypes: true })).find(item => item.name === "messageCleaner");
    assert(folder?.isDirectory());
    assert.equal(await resolvePluginName(fileURLToPath(new URL("../", pluginDirectory)), folder), "MessageCleaner");
    let load;
    globPlugins("discordDesktop", { includeUserPlugins: false }).setup({ onResolve() {}, onLoad(_, callback) { load = callback; } });
    const { code: registryCode } = await transform((await load()).contents, { format: "cjs" });
    const module = { exports: {} };
    vm.runInNewContext(registryCode, { module, exports: module.exports, require: name => name === "./moggcordplugins/messageCleaner" ? f.plugin : { name } });
    assert.equal(module.exports.default.MessageCleaner, f.plugin);
    assert.equal(f.plugin.enabledByDefault, false); assert.equal(f.plugin.required, false);
    assert.equal(module.exports.PluginMeta.MessageCleaner.folderName, "src/moggcordplugins/messageCleaner");
});

test("opening cleanup requires confirmation, and cancelling it performs no requests", async () => {
    const f = await setup();
    f.open(); await tick();
    assert.equal(f.alerts.length, 1); assert.equal(f.calls.length, 0);
    assert.match(JSON.stringify(f.alerts[0]), /Chosen channel/);
    assert.match(JSON.stringify(f.alerts[0]), /own|your/i);
    f.alerts[0].onCancel?.(); await tick();
    assert.equal(f.calls.length, 0); assert.equal(f.busy(), false);
});

test("cleanup deletes only the current account's messages in the explicitly chosen channel", async () => {
    const own = message(9), otherAuthor = message(8, { author: { id: "someone-else" } }), otherChannel = message(7, { channel_id: otherChannelId });
    const f = await setup({ get: async () => ({ body: [own, otherAuthor, otherChannel] }) });
    await f.begin(); await f.drain();
    assert.deepEqual(deletes(f), [`/channels/${channelId}/messages/${own.id}`]);
    assert(f.calls.every(call => call.url.startsWith(`/channels/${channelId}/messages`)));
});

test("system, reply and maximum-age filters apply to raw REST messages without changing saved settings", async () => {
    const own = message(9), system = message(8, { type: 7 }), typedReply = message(7, { type: 19 });
    const rawReply = message(6, { message_reference: { message_id: "parent" } }), clientReply = message(5, { messageReference: { message_id: "parent" } });
    const old = message(4, { timestamp: new Date(fixedNow - 8 * day).toISOString() }), invalid = message(3, { timestamp: "invalid" });
    const options = { skipReplies: true, skipSystemMessages: true, maxAge: 7, delayBetweenDeletes: 700, batchSize: 20, targetChannelId: "saved channel", showProgress: false, debugMode: true };
    const f = await setup({ settings: options, get: async () => ({ body: [own, system, typedReply, rawReply, clientReply, old, invalid] }) });
    const before = JSON.stringify(f.settings);
    await f.begin(); await f.drain();
    assert.deepEqual(deletes(f), [`/channels/${channelId}/messages/${own.id}`]);
    assert.equal(JSON.stringify(f.settings), before); assert.deepEqual(f.writes, []);
    for (const key of ["enabled", "targetChannelId", "delayBetweenDeletes", "batchSize", "showProgress", "debugMode", "skipSystemMessages", "skipReplies", "maxAge"]) assert(Object.hasOwn(f.schema, key), `Missing preserved setting: ${key}`);
});

test("replies and older messages remain eligible when their optional filters are disabled", async () => {
    const reply = message(2, { type: 19, message_reference: { message_id: "parent" } }), old = message(1, { timestamp: new Date(fixedNow - 400 * day).toISOString() });
    const f = await setup({ get: async () => ({ body: [reply, old] }) });
    await f.begin(); await f.drain();
    assert.deepEqual(deletes(f), [reply, old].map(value => `/channels/${channelId}/messages/${value.id}`));
});

test("pagination is sequential and uses the oldest fetched message even when it is filtered out", async () => {
    const first = [message(9), message(8, { author: { id: "someone-else" } })], second = [message(7), message(6)], last = message(5);
    const pages = [first, second, [last]], waiting = deferred(); let fetches = 0, activeDeletes = 0;
    const f = await setup({ settings: { batchSize: 2 }, get: async () => {
        assert.equal(activeDeletes, 0, "finish the previous page before fetching another");
        return { body: pages[fetches++] ?? [] };
    }, del: async request => {
        activeDeletes++; assert.equal(activeDeletes, 1, "delete requests must not overlap");
        if (request.url.endsWith(first[0].id)) await waiting.promise;
        activeDeletes--; return { status: 204 };
    } });
    await f.begin(); await tick();
    assert.equal(fetches, 1); assert.equal(deletes(f).length, 1);
    waiting.resolve(); await f.drain();
    const gets = f.calls.filter(call => call.method === "GET");
    assert.equal(gets.length, 3);
    assert.equal(requestURL(gets[0]), `/channels/${channelId}/messages?limit=2`);
    assert.equal(requestURL(gets[1]), `/channels/${channelId}/messages?limit=2&before=${first[1].id}`);
    assert.equal(requestURL(gets[2]), `/channels/${channelId}/messages?limit=2&before=${second[1].id}`);
    assert.deepEqual(deletes(f), [first[0], ...second, last].map(value => `/channels/${channelId}/messages/${value.id}`));
});

for (const stage of ["fetch", "delete", "delay", "rate-limit wait"]) for (const cancellation of ["stop action", "plugin stop", "account switch"]) test(`${cancellation} during a ${stage} prevents every further cleanup request`, async () => {
    const waiting = deferred(), page = [message(3), message(2)];
    const f = await setup({ settings: { batchSize: 2 },
        get: async () => {
            if (stage === "rate-limit wait") throw { status: 429, body: { retry_after: 60 } };
            return stage === "fetch" ? waiting.promise : { body: page };
        },
        del: async () => stage === "delete" ? waiting.promise : { status: 204 }
    });
    await f.begin(); await tick();
    assert.equal(f.calls.filter(call => call.method === "GET").length, 1);
    assert.equal(deletes(f).length, ["fetch", "rate-limit wait"].includes(stage) ? 0 : 1);
    if (["delay", "rate-limit wait"].includes(stage)) assert(f.timers.size > 0);
    const before = f.calls.length;
    if (cancellation === "stop action") f.stop();
    else if (cancellation === "plugin stop") f.plugin.stop();
    else f.switchUser("different-account");
    waiting.resolve(stage === "fetch" ? { body: page } : { status: 204 });
    await f.drain();
    assert.equal(f.calls.length, before);
    assert.equal(f.busy(), false);
    assertNotCompleted(f);
});

test("switching away and back while a fetch is pending keeps the original job cancelled", async () => {
    const waiting = deferred(), f = await setup({ get: () => waiting.promise });
    await f.begin(); f.switchUser("different-account"); f.switchUser(selfId);
    waiting.resolve({ body: [message(1)] }); await f.drain();
    assert.equal(f.calls.length, 1); assert.equal(deletes(f).length, 0); assertNotCompleted(f);
});

test("an account change while confirmation is open cannot clean the original channel as the new account", async () => {
    const f = await setup(); f.open(); f.switchUser("different-account"); f.confirm(); await f.drain();
    assert.equal(f.calls.length, 0);
});

test("disabling the plugin while confirmation is open prevents cleanup", async () => {
    const f = await setup(); f.open(); f.plugin.stop(); f.confirm(); await f.drain();
    assert.equal(f.calls.length, 0);
});

test("two open confirmations cannot start concurrent cleanup jobs", async () => {
    const waiting = deferred(), f = await setup({ get: () => waiting.promise });
    f.open(); f.open();
    assert.equal(f.alerts.length, 2);
    const first = f.alerts[0].onConfirm(), second = f.alerts[1].onConfirm();
    await tick(); assert.equal(f.calls.length, 1);
    waiting.resolve({ body: [] });
    await Promise.all([first, second]); await f.drain();
    assert.equal(f.calls.length, 1);
});

test("all existing setting defaults are retained", async () => {
    const f = await setup();
    assert.deepEqual(Object.fromEntries(Object.entries(f.schema).map(([name, value]) => [name, value.default])), {
        enabled: true, targetChannelId: "", delayBetweenDeletes: 1000, batchSize: 50,
        showProgress: true, debugMode: false, skipSystemMessages: true, skipReplies: false, maxAge: 0
    });
});

test("the user menu resolves the clicked user's DM without using an unrelated active channel", async () => {
    const clickedUser = "friend", directId = "1400000000000000300";
    const f = await setup({ dm: new Map([[clickedUser, directId]]) });
    f.channels.set(directId, { id: directId, type: 1, name: "Clicked user's DM" });
    await f.begin("user-context", { user: { id: clickedUser }, channel: f.channels.get(otherChannelId) }); await f.drain();
    assert.equal(f.calls.length, 1); assert(f.calls[0].url.startsWith(`/channels/${directId}/messages`));
});

test("a missing DM cannot fall back to the last active channel", async () => {
    const f = await setup();
    const menu = f.menu("user-context", { user: { id: "not-cached" }, channel: f.channels.get(otherChannelId) });
    const action = menu.find(item => item.props?.id === "vc-clean-messages")?.props.action;
    action?.(); await tick();
    f.alerts.at(-1)?.onConfirm?.(); await f.drain();
    assert.equal(f.calls.length, 0);
});

test("the group DM menu uses its explicit context channel", async () => {
    const f = await setup(); await f.begin("gdm-context", { channel: f.channels.get(channelId) }); await f.drain();
    assert.equal(f.calls.length, 1); assert(f.calls[0].url.startsWith(`/channels/${channelId}/messages`));
});

test("GET and DELETE rate limits wait for retry_after before retrying the same request", async () => {
    const own = message(1); let gets = 0, removals = 0;
    const f = await setup({ get: async () => {
        if (++gets === 1) throw { status: 429, body: { retry_after: 2.5 } };
        return { body: [own] };
    }, del: async () => {
        if (++removals === 1) throw { status: 429, body: { retry_after: 1.5 } };
        return { status: 204 };
    } });
    await f.begin(); assert.equal(gets, 1); assert.equal(removals, 0);
    await f.advance(2499); assert.equal(gets, 1);
    await f.advance(1); assert.equal(gets, 2); assert.equal(removals, 1);
    await f.advance(1499); assert.equal(removals, 1);
    await f.advance(1); assert.equal(removals, 2);
    await f.drain();
    assert.deepEqual(deletes(f), [`/channels/${channelId}/messages/${own.id}`, `/channels/${channelId}/messages/${own.id}`]);
});

for (const method of ["GET", "DELETE"]) test(`permanent ${method} rate limiting stops after bounded retries and reports failure instead of completion`, async () => {
    const limited = async () => { throw { status: 429, body: { retry_after: 0.25 } }; };
    const f = await setup(method === "GET" ? { get: limited } : { get: async () => ({ body: [message(2), message(1)] }), del: limited });
    await f.begin(); await f.drain();
    const retries = f.calls.filter(call => call.method === method);
    assert(retries.length > 1 && retries.length <= 8, "retry attempts must be finite");
    if (method === "DELETE") assert.equal(new Set(deletes(f)).size, 1, "never continue deleting after retry exhaustion");
    assertNotCompleted(f);
    assert.match(feedback(f), /fail|stop|error|rate limit/i);
});

for (const retryAfter of [undefined, -1, Infinity, 2_147_484]) test(`invalid rate-limit delay ${retryAfter} fails without a retry storm`, async () => {
    const f = await setup({ get: async () => { throw { status: 429, body: { retry_after: retryAfter } }; } });
    await f.begin(); await f.drain();
    assert.equal(f.calls.length, 1); assert.equal(f.timers.size, 0); assertNotCompleted(f);
});

for (const status of [403, 500]) test(`a ${status} fetch error is never reported as an empty successful channel`, async () => {
    const f = await setup({ get: async () => { throw { status }; } });
    await f.begin(); await f.drain();
    assert(f.calls.length <= 8); assert.equal(deletes(f).length, 0);
    assertNotCompleted(f);
    assert.match(feedback(f), /fail|stop|error/i);
});

test("a malformed message response aborts rather than claiming completion", async () => {
    const f = await setup({ get: async () => ({ body: { error: "Not a message list" } }) });
    await f.begin(); await f.drain();
    assert.equal(deletes(f).length, 0); assertNotCompleted(f);
    assert.match(feedback(f), /fail|stop|error/i);
});

test("repeated messages and a cursor that does not move cannot trigger duplicate deletes or an endless scan", async () => {
    const first = message(2), last = message(1); let requests = 0;
    const f = await setup({ settings: { batchSize: 2 }, get: async () => {
        assert(++requests <= 3, "stop scanning when Discord repeats the oldest cursor");
        return { body: [first, last] };
    } });
    await f.begin(); await f.drain();
    assert(requests <= 2);
    assert.deepEqual(deletes(f), [first, last].map(value => `/channels/${channelId}/messages/${value.id}`));
});

test("duplicate messages within a page stop the scan before any destructive requests", async () => {
    const first = message(3), middle = message(2), last = message(1);
    const pages = [[first, first, middle], [middle, last]], f = await setup({ settings: { batchSize: 3 }, get: async () => ({ body: pages.shift() ?? [] }) });
    await f.begin(); await f.drain();
    assert.equal(deletes(f).length, 0); assert.equal(f.calls.length, 1); assertNotCompleted(f);
});

test("overlapping pages stop without deleting any message a second time", async () => {
    const first = message(3), middle = message(2), last = message(1);
    const pages = [[first, middle], [middle, last]], f = await setup({ settings: { batchSize: 2 }, get: async () => ({ body: pages.shift() ?? [] }) });
    await f.begin(); await f.drain();
    assert.deepEqual(deletes(f), [first, middle].map(value => `/channels/${channelId}/messages/${value.id}`));
    assert.equal(f.calls.filter(call => call.method === "GET").length, 2); assertNotCompleted(f);
});

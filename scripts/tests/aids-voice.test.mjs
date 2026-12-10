/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { transform } from "esbuild";
import { globPlugins } from "../build/common.mjs";

const directory = new URL("../../src/moggcordplugins/aids.desktop/", import.meta.url);
const selfId = "1400000000000000001", channelId = "1400000000000000100";

async function compiled(file) {
    return (await transform(await readFile(new URL(file, directory), "utf8"), {
        loader: file.endsWith("tsx") ? "tsx" : "ts", format: "cjs", jsxFactory: "React.createElement"
    })).code;
}

function evaluate(code, imports, globals = {}) {
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports,
        require: name => { assert(Object.hasOwn(imports, name), `Unexpected runtime import: ${name}`); return imports[name]; }, ...globals
    });
    return module.exports;
}

function hookRenderer() {
    const slots = [], pending = new Map();
    let cursor = 0, component, tree, mounted = false, rendering = false, dirty = false, renderCount = 0;
    const render = () => {
        if (!mounted) return tree;
        if (rendering) { dirty = true; return tree; }
        do {
            assert(++renderCount <= 100, "Lifecycle notifications must not cause an unbounded synchronous render loop");
            dirty = false; rendering = true; cursor = 0; tree = component(); rendering = false;
            for (const [index, effect] of [...pending]) {
                pending.delete(index); slots[index]?.cleanup?.();
                slots[index] = { dependencies: effect.dependencies, cleanup: effect.callback() };
            }
        } while (dirty);
        return tree;
    };
    const useState = initial => {
        const index = cursor++;
        if (!Object.hasOwn(slots, index)) slots[index] = typeof initial === "function" ? initial() : initial;
        return [slots[index], value => {
            const next = typeof value === "function" ? value(slots[index]) : value;
            if (!Object.is(next, slots[index])) { slots[index] = next; render(); }
        }];
    };
    const useEffect = (callback, dependencies) => {
        const index = cursor++, previous = slots[index]?.dependencies;
        if (!dependencies || !previous || dependencies.some((value, i) => !Object.is(value, previous[i]))) pending.set(index, { callback, dependencies });
    };
    const React = {
        createElement: (type, props, ...children) => typeof type === "function" ? type({ ...props, children }) : { type, props: { ...props, children } },
        useState, useEffect,
        useRef: initial => { const index = cursor++; return slots[index] ??= { current: initial }; }
    };
    return {
        React, render,
        mount(value) { component = value; mounted = true; return render(); },
        unmount() { mounted = false; for (const slot of slots) slot?.cleanup?.(); pending.clear(); },
        tree: () => tree,
        renderCount: () => renderCount,
        useStateFromStores(stores, selector) {
            const [, setVersion] = useState(0);
            useEffect(() => {
                const update = () => setVersion(version => version + 1);
                stores.forEach(store => store.addChangeListener(update));
                return () => stores.forEach(store => store.removeChangeListener(update));
            }, stores);
            return selector();
        }
    };
}

function textContent(node) {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node !== "object") return String(node);
    if (Array.isArray(node)) return node.map(textContent).join(" ");
    return textContent(node.props?.children);
}

async function setup(t, configure = () => {}) {
    const hooks = hookRenderer(), intervals = new Map(), forbidden = [], logs = [], copies = [];
    let intervalId = 0, addressReads = 0;
    const trap = name => () => { forbidden.push(name); throw new Error(`Forbidden side effect: ${name}`); };
    const state = {
        connected: true, rtcState: "RTC_CONNECTED", rtcChannelId: channelId, voiceChannelId: channelId,
        userId: selfId, endpoint: { address: "192.0.2.10", port: 19341 },
        connection: {
            userId: selfId, channelId, context: "default", state: "RTC_CONNECTED", protocol: "udp",
            getVoiceAddress() { assert.equal(this, state.connection); addressReads++; return state.endpoint; },
            getStats: trap("getStats"), getConnectionTransportOptions: trap("getConnectionTransportOptions"),
            connect: trap("connection.connect"), disconnect: trap("connection.disconnect"), destroy: trap("connection.destroy"),
            setUdpEndpoint: trap("connection.setUdpEndpoint")
        }
    };
    const listeners = new Map();
    const store = (name, methods) => {
        const registered = new Set(); listeners.set(name, registered);
        return { ...methods, addChangeListener: callback => registered.add(callback), removeChangeListener: callback => registered.delete(callback) };
    };
    const rtc = store("rtc", {
        isConnected: () => state.connected, getState: () => state.rtcState,
        getChannelId: () => state.rtcChannelId, getRTCConnection: () => state.connection,
        getHostname: trap("hostname fallback"), getLastSessionVoiceChannelId: trap("last-session fallback")
    });
    const user = store("user", { getCurrentUser: () => state.userId ? { id: state.userId } : null });
    const selected = store("selected", { getVoiceChannelId: () => state.voiceChannelId });
    configure(state);
    if (state.connection) state.connection = new Proxy(state.connection, {
        set: (_, property) => trap(`connection mutation ${String(property)}`)(),
        deleteProperty: (_, property) => trap(`connection deletion ${String(property)}`)()
    });
    const imports = {
        "@api/Settings": { definePluginSettings: definitions => ({ store: Object.fromEntries(Object.entries(definitions).map(([k, v]) => [k, v.default])) }) },
        "@api/UserArea": { UserAreaButton: "UserAreaButton" },
        "@components/Button": { Button: "Button" },
        "@components/Heading": { Heading: "Heading" },
        "@components/Paragraph": { __esModule: true, default: "Paragraph", Paragraph: "Paragraph" },
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@utils/Logger": { Logger: class { log() {} warn() {} error() {} info() {} debug() {} } },
        "@utils/modal": { ModalCloseButton: "ModalCloseButton", ModalContent: "ModalContent", ModalFooter: "ModalFooter", ModalHeader: "ModalHeader", ModalRoot: "ModalRoot", openModal: trap("openModal") },
        "@utils/types": { __esModule: true, default: definition => definition, OptionType: { STRING: 0, NUMBER: 1, BOOLEAN: 2 } },
        "@webpack/common": {
            React: hooks.React, useState: hooks.React.useState, useEffect: hooks.React.useEffect,
            useStateFromStores: hooks.useStateFromStores, RTCConnectionStore: rtc, UserStore: user, SelectedChannelStore: selected,
            ChannelStore: { getChannel: () => null }, GuildStore: { getGuild: () => null },
            showToast: () => {}, TextInput: "TextInput", Toasts: { Type: { FAILURE: 1, SUCCESS: 0 } },
            RestAPI: { get: trap("RestAPI.get"), post: trap("RestAPI.post"), del: trap("RestAPI.del") },
            VoiceActions: { selectVoiceChannel: trap("join"), disconnect: trap("leave") },
            AuthenticationStore: { getToken: trap("account token") }
        },
        "@utils/clipboard": { copyToClipboard: value => copies.push(value) },
        "@utils/discord": { copyWithToast: value => copies.push(value) }
    };
    const plugin = evaluate(await compiled("index.tsx"), imports, {
        React: hooks.React, URL,
        setInterval: (callback, milliseconds) => { const id = ++intervalId; intervals.set(id, { callback, milliseconds }); return id; },
        clearInterval: id => intervals.delete(id),
        fetch: trap("fetch"), WebSocket: trap("new WebSocket"), XMLHttpRequest: trap("XMLHttpRequest"),
        VencordNative: { pluginHelpers: { AIDS: new Proxy({}, { get: (_, property) => trap(`native ${String(property)}`) }) } },
        console: Object.fromEntries(["log", "warn", "error", "info", "debug"].map(name => [name, (...args) => logs.push(args)]))
    }).default;
    const emit = () => { for (const callbacks of listeners.values()) for (const callback of [...callbacks]) callback(); };
    let mounted = false;
    const mount = () => { plugin.start?.(); mounted = true; return hooks.mount(plugin.settingsAboutComponent); };
    t.after(() => {
        if (mounted) hooks.unmount();
        plugin.stop?.();
        assert.deepEqual(forbidden, [], "passive display must not make network or account requests");
    });
    return {
        plugin, state, hooks, intervals, listeners, forbidden, logs, copies, mount, emit,
        text: () => textContent(hooks.tree()),
        serialized: () => JSON.stringify(hooks.tree()),
        refresh() { for (const { callback } of [...intervals.values()]) callback(); },
        reads: () => addressReads,
        assertPassive() { assert.deepEqual(forbidden, []); assert.deepEqual(logs, []); }
    };
}

const assertUnavailable = f => {
    assert.doesNotMatch(f.text(), /192\.0\.2\.10|19341|2001:db8|198\.51\.100/);
    assert.match(f.text(), /nicht|keine|unbekannt|verfügbar|unknown|unavailable|—/i);
    f.assertPassive();
};

test("AIDS is discoverable in the desktop catalog and remains optional and disabled by default", async t => {
    const f = await setup(t);
    assert.equal(f.plugin.name, "AIDS"); assert.equal(f.plugin.enabledByDefault, false);
    const registry = async kind => {
        let load;
        globPlugins(kind, { includeUserPlugins: false }).setup({ onResolve() {}, onLoad(_, callback) { load = callback; } });
        const { code } = await transform((await load()).contents, { format: "cjs" });
        return evaluate(code, new Proxy({}, {
            getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }),
            get: (_, name) => name === "./moggcordplugins/aids.desktop" ? f.plugin : { name }
        }));
    };
    const desktop = await registry("discordDesktop");
    assert.equal(desktop.default.AIDS, f.plugin); assert.equal(f.plugin.required, false); assert.equal(f.plugin.enabledByDefault, false);
    assert.equal(desktop.PluginMeta.AIDS.folderName, "src/moggcordplugins/aids.desktop");
    const web = await registry("web");
    assert.equal(web.default.AIDS, undefined); assert.equal(web.ExcludedPlugins.AIDS, "desktop");
    const source = await readFile(new URL("index.tsx", directory), "utf8");
    assert.match(source, /Copyright \(c\) 2026 [^\r\n]+contributors/);
    assert.match(source, /SPDX-License-Identifier: GPL-3\.0-or-later/);
});

for (const [address, port, expected] of [
    ["192.0.2.10", 1, "192.0.2.10:1"], ["198.51.100.27", 65535, "198.51.100.27:65535"],
    ["2001:db8::1", 19341, "[2001:db8::1]:19341"], ["::ffff:192.0.2.10", 5000, "[::ffff:192.0.2.10]:5000"]
]) test(`the current UDP server ${address} is formatted with its validated port`, async t => {
    const f = await setup(t, state => { state.endpoint = { address, port }; });
    f.mount();
    assert(f.reads() > 0); assert(f.text().includes(expected), f.text());
    f.assertPassive();
});

for (const address of ["discord.media.example", "wss://voice.example", "192.0.2.999", "192.168.01.1", "127.1", "0x7f000001", "3221225994", "192.0.2.1:19341", "[2001:db8::1]", "2001:db8::1%eth0", "2001:db8:::1", " 192.0.2.10", "", null]) test(`invalid or nonliteral media address ${address} is unavailable`, async t => {
    const f = await setup(t, state => { state.endpoint.address = address; });
    f.mount(); assertUnavailable(f);
});

for (const port of [0, -1, 65536, 1.5, "19341", NaN, Infinity, null, undefined]) test(`invalid UDP port ${port} is unavailable`, async t => {
    const f = await setup(t, state => { state.endpoint.port = port; });
    f.mount(); assertUnavailable(f);
});

const invalidConnections = [
    ["no connected RTC session", state => { state.connected = false; }],
    ["RTC still connecting", state => { state.rtcState = "RTC_CONNECTING"; }],
    ["no signed-in account", state => { state.userId = null; }],
    ["no current voice channel", state => { state.voiceChannelId = null; }],
    ["a different selected voice channel", state => { state.voiceChannelId = "different"; }],
    ["a different RTC channel", state => { state.rtcChannelId = "different"; }],
    ["an RTC object for another account", state => { state.connection.userId = "different"; }],
    ["an RTC object for another channel", state => { state.connection.channelId = "different"; }],
    ["a stream connection", state => { state.connection.context = "stream"; }],
    ["an unready media connection", state => { state.connection.state = "RTC_CONNECTING"; }],
    ["TCP transport", state => { state.connection.protocol = "tcp"; }],
    ["unknown transport", state => { delete state.connection.protocol; }],
    ["a missing RTC object", state => { state.connection = null; }],
    ["a missing passive getter", state => { delete state.connection.getVoiceAddress; }],
    ["a throwing passive getter", state => { state.connection.getVoiceAddress = () => { throw new Error("PRIVATE_TOKEN"); }; }],
    ["no known media endpoint", state => { state.endpoint = null; }]
];

for (const [reason, configure] of invalidConnections) test(`${reason} never exposes another or stale endpoint`, async t => {
    const f = await setup(t, configure); f.mount(); assertUnavailable(f);
});

for (const [shape, value] of [
    ["renamed fields", { ip: "192.0.2.10", udpPort: 19341 }],
    ["an array with endpoint properties", Object.assign([], { address: "192.0.2.10", port: 19341 })],
    ["an unexpected asynchronous result", Promise.resolve({ address: "192.0.2.10", port: 19341 })]
]) test(`a getter returning ${shape} is unavailable without speculative fallbacks`, async t => {
    const f = await setup(t, state => { state.endpoint = value; });
    f.mount(); assertUnavailable(f);
});

test("hostname, local discovery address and native stats cannot substitute for a missing server getter", async t => {
    const f = await setup(t, state => {
        delete state.connection.getVoiceAddress;
        state.connection.hostname = "voice.example";
        state.connection.transportInfo = { address: "203.0.113.1", port: 50000 };
        state.connection.stats = { transport: { localAddress: "203.0.113.2:50001" } };
    });
    f.mount(); assertUnavailable(f);
    assert.doesNotMatch(f.text(), /203\.0\.113|50000|50001|voice\.example/);
});

test("only address and port are read and no connection secrets enter rendering, logs or copying", async t => {
    let secretReads = 0;
    const f = await setup(t, state => {
        for (const object of [state.connection, state.endpoint]) {
            Object.defineProperty(object, "token", { enumerable: true, get() { secretReads++; return "PRIVATE_TOKEN"; } });
            Object.defineProperty(object, "sessionId", { enumerable: true, get() { secretReads++; return "PRIVATE_SESSION"; } });
            Object.defineProperty(object, "secretKey", { enumerable: true, get() { secretReads++; return "PRIVATE_KEY"; } });
        }
    });
    f.mount();
    assert(f.text().includes("192.0.2.10:19341"));
    assert.equal(secretReads, 0); assert.doesNotMatch(f.serialized(), /PRIVATE_|token|sessionId|secretKey/);
    assert.doesNotMatch(JSON.stringify(f.logs), /PRIVATE_/); assert.doesNotMatch(JSON.stringify(f.copies), /PRIVATE_/);
    f.assertPassive();
});

for (const [reason, change] of [
    ["leaving voice", state => { state.connected = false; state.rtcState = "DISCONNECTED"; state.voiceChannelId = null; }],
    ["switching account", state => { state.userId = "other-account"; }],
    ["changing channel", state => { state.voiceChannelId = "other-channel"; }],
    ["reconnecting", state => { state.rtcState = "RTC_CONNECTING"; }]
]) test(`${reason} clears the previous endpoint immediately`, async t => {
    const f = await setup(t); f.mount(); assert(f.text().includes("192.0.2.10:19341"));
    change(f.state); f.emit(); assertUnavailable(f);
});

test("server migration refreshes only the current read-only endpoint", async t => {
    const f = await setup(t); f.mount();
    f.state.endpoint = { address: "198.51.100.27", port: 5000 };
    f.refresh();
    assert(f.text().includes("198.51.100.27:5000")); assert.doesNotMatch(f.text(), /192\.0\.2\.10|19341/); f.assertPassive();
});

for (const change of ["account", "channel", "connection", "state"]) test(`a ${change} change inside the synchronous getter cannot publish its stale result`, async t => {
    const f = await setup(t, state => {
        const current = state.connection;
        current.getVoiceAddress = () => {
            if (change === "account") state.userId = "different";
            else if (change === "channel") state.voiceChannelId = "different";
            else if (change === "connection") state.connection = { ...current };
            else state.rtcState = "RTC_CONNECTING";
            return state.endpoint;
        };
    });
    f.mount(); assertUnavailable(f);
});

test("stopping the plugin clears mounted output and cancels refresh work", async t => {
    const f = await setup(t); f.mount(); assert(f.text().includes("192.0.2.10:19341"));
    const callbacks = [...f.intervals.values()].map(timer => timer.callback);
    f.plugin.stop(); assertUnavailable(f);
    assert.equal(f.intervals.size, 0, "stopping must cancel the mounted refresh timer");
    const reads = f.reads(); callbacks.forEach(callback => callback());
    assert.equal(f.reads(), reads); assertUnavailable(f);
    f.hooks.unmount(); assert.equal(f.intervals.size, 0);
    for (const callbacks of f.listeners.values()) assert.equal(callbacks.size, 0);
});

test("enabling the plugin again refreshes a still-mounted component without duplicate polling", async t => {
    const f = await setup(t); f.mount(); assert.equal(f.intervals.size, 1);
    f.plugin.stop(); assertUnavailable(f); assert.equal(f.intervals.size, 0);
    f.state.endpoint = { address: "198.51.100.27", port: 5000 };
    f.plugin.start();
    assert(f.text().includes("198.51.100.27:5000")); assert.doesNotMatch(f.text(), /192\.0\.2\.10|19341/);
    assert.equal(f.intervals.size, 1); f.assertPassive();
});

test("lifecycle notifications visit a mounted listener once when synchronous effects replace its subscription", async t => {
    const f = await setup(t); f.mount();
    for (let cycle = 0; cycle < 4; cycle++) {
        const beforeStop = f.hooks.renderCount();
        f.plugin.stop();
        assert.equal(f.hooks.renderCount() - beforeStop, 1, "do not revisit the listener added by synchronous stop cleanup");
        assertUnavailable(f); assert.equal(f.intervals.size, 0);
        const beforeStart = f.hooks.renderCount();
        f.plugin.start();
        assert.equal(f.hooks.renderCount() - beforeStart, 1, "do not revisit the listener added by synchronous start cleanup");
        assert(f.text().includes("192.0.2.10:19341")); assert.equal(f.intervals.size, 1);
    }
    assert.equal(f.hooks.renderCount(), 9); f.assertPassive();
});

test("closing the settings component releases every timer and store subscription", async t => {
    const f = await setup(t); f.mount(); assert(f.intervals.size > 0);
    f.hooks.unmount();
    assert.equal(f.intervals.size, 0);
    for (const callbacks of f.listeners.values()) assert.equal(callbacks.size, 0);
    const reads = f.reads(); f.refresh(); f.emit(); assert.equal(f.reads(), reads); f.assertPassive();
});

test("live sync pushes apfel, birne, user and channel name to native sendLive when apiKey is set", async t => {
    const liveCalls = [];
    const imports = {
        "@api/Settings": {
            definePluginSettings: definitions => ({
                store: {
                    ...Object.fromEntries(Object.entries(definitions).map(([k, v]) => [k, v.default])),
                    apiKey: "test-live-key",
                    liveSync: true
                }
            })
        },
        "@api/UserArea": { UserAreaButton: "UserAreaButton" },
        "@components/Button": { Button: "Button" },
        "@components/Heading": { Heading: "Heading" },
        "@components/Paragraph": { __esModule: true, default: "Paragraph", Paragraph: "Paragraph" },
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@utils/Logger": { Logger: class { log() {} warn() {} error() {} info() {} debug() {} } },
        "@utils/modal": { ModalCloseButton: "ModalCloseButton", ModalContent: "ModalContent", ModalFooter: "ModalFooter", ModalHeader: "ModalHeader", ModalRoot: "ModalRoot", openModal: () => {} },
        "@utils/types": { __esModule: true, default: definition => definition, OptionType: { STRING: 0, NUMBER: 1, BOOLEAN: 2 } },
        "@webpack/common": {
            React: hookRenderer().React, useState: () => [0, () => {}], useEffect: () => {},
            useStateFromStores: (_s, sel) => sel(),
            RTCConnectionStore: (() => {
                const rtcConn = {
                    userId: selfId, channelId, context: "default", state: "RTC_CONNECTED", protocol: "udp",
                    getVoiceAddress: () => ({ address: "104.29.146.35", port: 19324 })
                };
                return {
                    isConnected: () => true, getState: () => "RTC_CONNECTED", getChannelId: () => channelId,
                    getRTCConnection: () => rtcConn
                };
            })(),
            UserStore: { getCurrentUser: () => ({ id: selfId, username: "max" }) },
            SelectedChannelStore: { getVoiceChannelId: () => channelId },
            ChannelStore: { getChannel: () => ({ id: channelId, name: "Talk 1", guild_id: "g1" }) },
            GuildStore: { getGuild: () => ({ id: "g1", name: "Mein Server" }) },
            showToast: () => {}, TextInput: "TextInput", Toasts: { Type: { FAILURE: 1, SUCCESS: 0 } }
        }
    };
    const plugin = evaluate(await compiled("index.tsx"), imports, {
        URL,
        setInterval: () => 1,
        clearInterval: () => {},
        VencordNative: {
            pluginHelpers: {
                AIDS: {
                    sendLive: async payload => { liveCalls.push(payload); return { ok: true, status: 200 }; },
                    openLink: () => { throw new Error("live sync must not call openLink"); }
                }
            }
        }
    }).default;
    t.after(() => plugin.stop?.());
    plugin.start?.();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(liveCalls.length, 1);
    assert.equal(liveCalls[0].active, true);
    assert.equal(liveCalls[0].apfel, "104.29.146.35");
    assert.equal(liveCalls[0].birne, "19324");
    assert.equal(liveCalls[0].user, "max");
    assert.equal(liveCalls[0].channelName, "Talk 1");
    assert.equal(liveCalls[0].guildName, "Mein Server");
});

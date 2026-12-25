/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const FOLDER = "src/plugins/_core/configSharing";
const GUILD = "1508856416138694686";
const CHANNEL = "1582505250156445747";
const ME = "111111111111111111";
const plain = value => JSON.parse(JSON.stringify(value));

const REAL = ["@api/PluginProfiles", "@api/SettingsSnapshots", "@utils/text", "@utils/types", "@utils/patches", "@vencord/discord-types/enums"];
const { outputFiles: [bundle] } = await build({
    stdin: {
        contents: `
            export * from "./banRisk";
            export * from "./config";
            export * from "./discord";
            export * from "./format";
            export * from "./modals";
            export * from "./privacy";
            export { default as plugin } from "./index";
            export { restoreSnapshot, listSnapshots } from "@api/SettingsSnapshots";
            export { OptionType } from "@utils/types";
            export { canonicalizeMatch, canonicalizeReplace } from "@utils/patches";
        `,
        resolveDir: FOLDER, loader: "ts"
    },
    bundle: true, write: false, format: "cjs", platform: "neutral", target: "es2022", logLevel: "error",
    jsx: "transform", jsxFactory: "h", jsxFragment: "Fragment", loader: { ".css": "empty" },
    plugins: [{ name: "stand-ins", setup(builder) {
        builder.onResolve({ filter: /^[@~]|intlHash$/ }, args => REAL.includes(args.path) ? undefined : { path: args.path, external: true });
    } }]
});

const Type = { STRING: 0, NUMBER: 1, BIGINT: 2, BOOLEAN: 3, SELECT: 4, SLIDER: 5, COMPONENT: 6, CUSTOM: 7 };
const choices = (...values) => values.map((value, i) => ({ label: `Choice ${value}`, value, default: i === 0 }));

function createPlugins() {
    const definitions = {
        ClientTheme: { options: { color: { type: Type.STRING, default: "" }, nitro: { type: Type.BOOLEAN, default: false } } },
        MessageCleaner: { options: { enabled: { type: Type.BOOLEAN, default: false }, delay: { type: Type.NUMBER, default: 500, min: 100, max: 5000 } }, patches: [{}] },
        MentionColors: {
            options: {
                directColor: { type: Type.STRING, default: "#ff0000" },
                blockedWords: { type: Type.STRING, default: "" },
                mode: { type: Type.SELECT, options: choices("soft", "bold", "off") },
                strength: { type: Type.SLIDER, default: 50, markers: [0, 50, 100] },
                evenOnly: { type: Type.NUMBER, default: 2, isValid: value => value % 2 === 0 || "Only even numbers" },
                animated: { type: Type.BOOLEAN, default: true },
                restarts: { type: Type.BOOLEAN, default: false, restartNeeded: true },
                neverSet: { type: Type.BOOLEAN },
                secretSwitch: { type: Type.BOOLEAN, default: false, hidden: true },
                people: { type: Type.CUSTOM, default: ["123456789012345678"] },
                bigNumber: { type: Type.BIGINT, default: 1n },
                panel: { type: Type.COMPONENT }
            }
        },
        AutoCorrect: { options: { language: { type: Type.SELECT, options: choices("en", "de") }, underline: { type: Type.BOOLEAN, default: true } } },
        ViewIcons: { enabledByDefault: true },
        Hidden: { hidden: true },
        Core: { required: true },
        SomeAPI: {},
        MyOwn: { options: { on: { type: Type.BOOLEAN, default: false } } }
    };
    return Object.fromEntries(Object.entries(definitions).map(([name, plugin]) => [name, { name, settings: {}, ...plugin }]));
}

const ON = { ClientTheme: false, MessageCleaner: false, MentionColors: true, AutoCorrect: true, ViewIcons: true, Hidden: true, Core: true, SomeAPI: true, MyOwn: true };

function setup({ on = ON, stored = {}, permissions = ["VIEW_CHANNEL", "SEND_MESSAGES", "ATTACH_FILES"], isMember = true, channel = {}, posts = {}, files = {}, state = [] } = {}) {
    const calls = [];
    const Plugins = createPlugins();
    const plugins = Object.fromEntries(Object.keys(Plugins).map(name => [name, { enabled: !!on[name], ...stored[name] }]));
    const PlainSettings = { plugins };
    const listeners = {};
    const Settings = {
        plugins: Object.fromEntries(Object.entries(plugins).map(([name, values]) => [name, new Proxy(values, {
            set(target, key, value) {
                target[key] = value;
                calls.push(["set", name, key, value]);
                listeners[`${name}.${key}`]?.(value);
                return true;
            }
        })]))
    };
    const isChoosablePlugin = name => name in Plugins && !Plugins[name].required && !name.endsWith("API");
    const store = new Map();
    const channels = { [CHANNEL]: { id: CHANNEL, name: "configs", type: 0, flags: 0, isForumLikeChannel: () => false, ...channel } };
    const component = name => Object.assign(() => null, { displayName: name });
    const t = (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]);
    const mocks = {
        "~plugins": { __esModule: true, default: Plugins, PluginMeta: { MyOwn: { userPlugin: true } } },
        "@api/DataStore": { get: async key => store.get(key), set: async (key, value) => { calls.push(["save"]); store.set(key, value); } },
        "@api/HeaderBar": { isStealthModeEnabled: () => app.isStealth },
        "@api/PluginManager": {
            isPluginEnabled: name => plugins[name]?.enabled,
            pluginRequiresRestart: plugin => !!plugin.patches,
            startDependenciesRecursive: () => ({ restartNeeded: false, failures: [] }),
            startPlugin: plugin => { calls.push(["start", plugin.name]); return plugin.started = true; },
            stopPlugin: plugin => { calls.push(["stop", plugin.name]); plugin.started = false; return true; }
        },
        "@api/SafeMode": { IS_SAFE_MODE: false, isChoosablePlugin, getChosenPlugins: () => Object.keys(plugins).filter(name => plugins[name].enabled && isChoosablePlugin(name)) },
        "@api/Settings": { PlainSettings, Settings },
        "@api/SettingsSync/offline": {
            exportSettings: async () => JSON.stringify({ settings: PlainSettings }),
            importSettings: async data => {
                for (const [name, values] of Object.entries(JSON.parse(data).settings.plugins)) Object.assign(plugins[name], values);
            },
            stripSensitiveData: settings => settings
        },
        "@components/Button": { Button: component("Button") },
        "@components/Flex": { Flex: component("Flex") },
        "@components/Heading": { Heading: component("Heading") },
        "@components/Notice": { Notice: { Warning: component("Warning") } },
        "@components/Paragraph": { Paragraph: component("Paragraph") },
        "@utils/css": { classNameFactory: prefix => (...names) => names.map(name => prefix + name).join(" ") },
        "@utils/discord": { copyWithToast: (text, message) => calls.push(["copy", text, message]), openInviteModal: async code => calls.push(["invite", code]) },
        "@utils/i18n": { t, useI18n: () => ({ t }) },
        "@utils/Logger": { Logger: class { warn() { } error() { } } },
        "@utils/margins": { Margins: {} },
        "@utils/misc": { isObject: value => typeof value === "object" && value !== null && !Array.isArray(value) },
        "@utils/promptToRestart": { promptToRestart: (_, { title }) => calls.push(["restart", title]) },
        "@utils/web": {},
        "@webpack/common": {
            Alerts: { show: alert => { calls.push(["alert", alert.title, alert.body]); app.alert = alert; } },
            ChannelRouter: { transitionToChannel: id => calls.push(["open", id]) },
            ChannelStore: { getChannel: id => channels[id] },
            closeAllModals: () => { },
            CloudUploader: class {
                constructor({ file }) { this.file = file; this.listeners = {}; }
                on(event, listener) { this.listeners[event] = listener; }
                upload() {
                    if (posts.failUpload) return this.listeners.error();
                    app.uploaded = this.file;
                    this.filename = this.file.name;
                    this.uploadedFilename = "uploads/1/moggcord-config.json";
                    this.listeners.complete();
                }
            },
            Constants: { Endpoints: { MESSAGES: id => `/channels/${id}/messages` } },
            FluxDispatcher: { dispatch() { } },
            GuildStore: { getGuild: id => isMember && id === GUILD ? { id } : undefined },
            Modal: component("Modal"),
            openModal: render => app.modals.push(render({ onClose: () => calls.push(["close"]), transitionState: 1 })),
            PermissionsBits: { VIEW_CHANNEL: "VIEW_CHANNEL", SEND_MESSAGES: "SEND_MESSAGES", ATTACH_FILES: "ATTACH_FILES" },
            PermissionStore: { can: permission => permissions.includes(permission) },
            RestAPI: {
                post: async request => {
                    if (request.url === "/attachments/refresh-urls") return { body: { refreshed_urls: [{ refreshed: files.refreshed }] } };
                    if (posts.error) throw posts.error;
                    app.posted.push(plain(request));
                }
            },
            showToast: (message, type) => calls.push(["toast", type, message]),
            TextArea: component("TextArea"),
            TextInput: component("TextInput"),
            Toasts: { Type: { SUCCESS: "success", FAILURE: "failure" } },
            UserStore: { getCurrentUser: () => ({ id: ME }) },
            useState: initial => [state.length ? state.shift() : initial, value => calls.push(["state", value])]
        }
    };
    const app = { calls, plugins, Plugins, listeners, store, modals: [], posted: [], isStealth: false, fetched: [], mocks, state };
    const module = { exports: {} };
    vm.runInNewContext(bundle.text, {
        require: name => mocks[name] ?? {}, module, exports: module.exports, crypto, File, TextEncoder, TextDecoder, AbortSignal, WeakMap, Symbol, console,
        h: (type, props, ...children) => ({ type, props: { ...props, children } }),
        VERSION: "1.20.0",
        VencordNative: { settings: { set: async () => { calls.push(["flush"]); } } },
        fetch: async url => {
            app.fetched.push(url);
            const text = files[url];
            return { ok: text !== undefined, text: async () => text };
        }
    });
    return Object.assign(app, module.exports);
}

const config = (on, settings, rest) => ({ v: 1, app: "pc", moggcord: "1.20.0", on, settings, ...rest });
const render = element => element.type(element.props);
const texts = node => node == null || typeof node === "boolean" ? [] : Array.isArray(node) ? node.flatMap(texts)
    : typeof node !== "object" ? [String(node)] : texts(typeof node.type === "function" && !node.type.displayName ? render(node) : node.props.children);
const message = (content, attachments = [], author = "222222222222222222") => Object.assign(Object.create({ isMessage: true }), { id: "1", channel_id: "2", content, attachments, author: { id: author } });
const file = { filename: "moggcord-config.json", url: "https://cdn.discordapp.com/attachments/1/2/moggcord-config.json?ex=1", size: 300 };

const readFolder = path => readdirSync(path, { recursive: true, withFileTypes: true })
    .filter(entry => /\.tsx?$/.test(entry.name))
    .map(entry => readFileSync(`${entry.parentPath}/${entry.name}`, "utf8")).join("\n");
const sources = ["src/plugins", "src/moggcordplugins", "src/plugins/_core"].flatMap(root => readdirSync(root, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith("_"))
    .map(entry => entry.isDirectory() ? readFolder(`${root}/${entry.name}`) : readFileSync(`${root}/${entry.name}`, "utf8")));
const sourceOf = plugin => sources.find(source => new RegExp(`^(?:\\s+name:|const \\w+ =) "${plugin}"[,;]`, "m").test(source));

test("a config carries switches, numbers and choices, and only text that's listed as harmless", () => {
    const { Plugins, publicSettings, OptionType } = setup();
    assert.deepEqual(plain(Object.fromEntries(Object.entries(Type).map(([name]) => [name, OptionType[name]]))), Type);

    const values = {
        directColor: "#00ff00", blockedWords: "my ex", mode: "bold", strength: 70, evenOnly: 4, animated: false, restarts: true, neverSet: true,
        secretSwitch: true, people: ["123456789012345678"], bigNumber: 5n, panel: "x", unknown: "x", enabled: true
    };
    const read = values => plain(publicSettings(Plugins.MentionColors, key => values[key]));
    assert.deepEqual(read(values), { directColor: "#00ff00", mode: "bold", strength: 70, evenOnly: 4, animated: false, restarts: true, neverSet: true });
    assert.deepEqual(plain(publicSettings(Plugins.AutoCorrect, () => true)), { underline: true });
    assert.deepEqual(plain(publicSettings(Plugins.ClientTheme, () => "blue")), {});
    assert.deepEqual(plain(publicSettings(Plugins.ViewIcons, () => true)), {});

    assert.deepEqual(read({ strength: 900, evenOnly: 1e300 }), { strength: 100 });
    assert.deepEqual(read({ strength: "70", evenOnly: 3, mode: "loud", animated: "true", directColor: 5 }), {});
    assert.deepEqual(plain(publicSettings(Plugins.MessageCleaner, () => 1)), { delay: 100 });
    assert.deepEqual(plain(publicSettings(Plugins.MessageCleaner, () => NaN)), {});
    for (const text of ["https://evil.example", "red; background: url(x)", "<b>", "</style>", "a".repeat(65), "123456789012345678", "a\nb", "\"", "`", "\\65"]) assert.deepEqual(read({ directColor: text }), {}, text);
});

test("every listed setting still exists with the right kind, and no harmless text is a secret", () => {
    const { HARMLESS_TEXTS, PERSONAL_CHOICES } = setup();
    const secrets = /SENSITIVE_PLUGIN_KEYS = new Set\(\[([^\]]+)\]/.exec(readFileSync("src/api/SettingsSync/offline.ts", "utf8"))[1];
    for (const [list, isText] of [[HARMLESS_TEXTS, true], [PERSONAL_CHOICES, false]]) {
        for (const [plugin, keys] of Object.entries(list)) {
            const source = sourceOf(plugin);
            assert.ok(source, plugin);
            for (const key of keys) {
                const types = [...source.matchAll(new RegExp(`\\b${key}: \\{[^{}]*?type: OptionType\\.(\\w+)`, "g"))].map(([, type]) => type);
                assert.ok(types.length && types.every(type => type === "STRING" === isText), `${plugin}.${key}: ${types}`);
                assert.equal(secrets.includes(`"${key}"`), false, key);
            }
        }
    }
});

test("every plugin with a warning exists", () => {
    const { getBanRisk } = setup();
    const names = [...readFileSync(`${FOLDER}/banRisk.ts`, "utf8").matchAll(/case "(\w+)":/g)].map(([, name]) => name);
    assert.ok(names.length > 30);
    for (const name of names) {
        assert.ok(sourceOf(name), name);
        assert.match(getBanRisk(name), /^It .+\.$/, name);
    }
    assert.equal(getBanRisk("ViewIcons"), undefined);
});

test("my config has the plugins others can use, and leaves out hidden, required, own and helper ones", () => {
    const app = setup({ stored: { MentionColors: { mode: "bold", blockedWords: "my ex", people: ["1"] }, AutoCorrect: { language: "de" }, MyOwn: { on: true } } });
    const before = plain(app.plugins);
    const { config, changed, names } = app.draftConfig("  My *cool*\n@everyone <setup> ");

    assert.deepEqual(plain(config), {
        v: 1, app: "pc", name: "My cool everyone setup", moggcord: "1.20.0", on: ["AutoCorrect", "MentionColors", "ViewIcons"],
        settings: {
            AutoCorrect: { underline: true },
            MentionColors: { directColor: "#ff0000", mode: "bold", strength: 50, evenOnly: 2, animated: true, restarts: false, neverSet: false }
        }
    });
    assert.deepEqual(plain(changed), { MentionColors: { mode: "bold" } });
    assert.deepEqual(plain(names), ["MentionColors", "AutoCorrect", "ViewIcons"]);
    assert.deepEqual(plain(app.plugins), before);
    assert.doesNotMatch(JSON.stringify(config), /my ex|people|language|MyOwn/);

    assert.throws(() => setup({ on: { Core: true, SomeAPI: true, Hidden: true, MyOwn: true } }).draftConfig(""), /Turn on some plugins first/);
});

test("a config survives the way through its file, its text and a message around it", () => {
    const app = setup({ stored: { MentionColors: { mode: "bold" } } });
    const draft = app.draftConfig("Daily");
    const fromFile = app.parseConfig(`\uFEFF${app.configFile(draft)}`);
    assert.deepEqual([fromFile.name, plain(fromFile.payload)], ["Daily", plain(draft.config)]);

    const { text, settingsLeftOut } = app.configText(draft);
    assert.equal(settingsLeftOut, false);
    const fromText = app.parseConfigMessage(`look at this\n${text}\nnice?`);
    assert.equal(fromText.name, "Daily");
    assert.deepEqual(plain(fromText.payload), config(plain(draft.config.on), { MentionColors: { mode: "bold" } }));
    assert.equal(app.replaceConfigText(`look\n${text}\nnice?`, "HERE"), "look\nHERE\nnice?");

    assert.equal(app.configPost(draft), "### 🧩 Daily\n3 plugins for Moggcord PC, 1 with their own settings\nMentionColors, AutoCorrect, ViewIcons\n-# Open this in Moggcord PC and click \"Use this config\".");
    assert.equal(app.describeConfig("", ["A"], 0), "### 🧩 Untitled config\n1 plugin for Moggcord PC\nA");
    assert.match(app.describeConfig("x", "ABCDEFGHIJ".split(""), 0), /A, B, C, D, E, F, G, H and 2 more$/);

    const long = { ...draft, changed: { MentionColors: { directColor: "x".repeat(2000) } } };
    assert.equal(app.configText(long).settingsLeftOut, true);
    assert.equal(app.parseConfig(app.configText(long).text).payload.settings, undefined);

    for (const text of ["", "null", "[]", "{", "hello", "{\"settings\":{\"plugins\":{}}}", "```moggcord-config\nnope\n```", "```moggcord-profile\n{\"v\":1,\"app\":\"pc\"}\n```", "\"x\"", " ".repeat(256 * 1024 + 1)]) {
        assert.equal(app.parseConfig(text), null, text.slice(0, 40));
    }
    for (const name of ["moggcord-config.json", "moggcord-config (2).json", "moggcord-config_1.txt", "MOGGCORD-CONFIG.JSON"]) assert.equal(app.isConfigFile(name), true, name);
    for (const name of ["config.json", "moggcord-config.exe", "moggcord-config.json.exe", "x-moggcord-config.json"]) assert.equal(app.isConfigFile(name), false, name);
});

test("a config from someone else changes only what a config may carry", () => {
    const { planConfig } = setup({ stored: { MentionColors: { animated: false } } });
    const plan = plain(planConfig(config(["ClientTheme", "MentionColors", "Hidden", "Core", "SomeAPI", "MyOwn", "FromTheFuture", "constructor", "<b>evil</b>", "x".repeat(41), 5, null, ["ViewIcons"], { a: 1 }, "MentionColors"], {
        ClientTheme: { color: "red", nitro: true, enabled: true },
        MentionColors: JSON.parse('{"animated":false,"mode":"bold","strength":9000,"blockedWords":"x","people":[],"secretSwitch":true,"evenOnly":3,"__proto__":{"restarts":true}}'),
        ViewIcons: { enabled: false }, AutoCorrect: { underline: false }, Core: { enabled: false }
    }, { moggcord: "1.21.0" })));

    assert.deepEqual(plan, {
        on: ["ClientTheme"], off: ["AutoCorrect", "ViewIcons", "MyOwn"],
        settings: { ClientTheme: { nitro: true }, MentionColors: { mode: "bold", strength: 100 } },
        missing: ["FromTheFuture", "constructor"], isFromNewer: true
    });
    for (const settings of [undefined, null, [], "x", { MentionColors: null }, { MentionColors: ["bold"] }]) assert.deepEqual(plain(planConfig(config(["MentionColors"], settings)).settings), {});
    for (const [moggcord, isNewer] of [["1.20.0", false], ["1.9.9", false], ["1.20.1", true], ["2.0.0", true], ["9", false], [5, false], [undefined, false]]) {
        assert.equal(planConfig(config(["MentionColors"], {}, { moggcord })).isFromNewer, isNewer, moggcord);
    }
});

test("configs from phones, from the future and without any plugin are refused with a reason", () => {
    const { planConfig } = setup();
    assert.throws(() => planConfig(config(["MentionColors"], {}, { app: "mobile" })), /for Moggcord on phones, so it can't be used on a PC/);
    assert.throws(() => planConfig(config(["MentionColors"], {}, { v: 2 })), /from a newer Moggcord/);
    assert.throws(() => planConfig(config(["MentionColors"], {}, { app: "watch" })), /from a newer Moggcord/);
    assert.throws(() => planConfig(config("MentionColors")), /from a newer Moggcord/);
    assert.throws(() => planConfig(config(["Core", "Nope"])), /doesn't turn on any plugins this app has/);
});

test("using a config saves the setup first, adds to it or replaces it, and can be undone exactly", async () => {
    for (const onlyThis of [false, true]) {
        const app = setup({ stored: { MentionColors: { mode: "off", blockedWords: "my ex" } } });
        const before = plain(app.plugins);
        const plan = app.planConfig(config(["ClientTheme", "MentionColors"], { MentionColors: { mode: "bold", animated: false }, ClientTheme: { nitro: true } }));
        assert.equal(await app.applyConfig(plan, onlyThis), false);

        const order = app.calls.map(([name]) => name);
        assert.deepEqual(order.slice(0, 2), ["flush", "save"]);
        assert.ok(order.indexOf("set") > 1 && order.lastIndexOf("set") > order.indexOf("save") && order.indexOf("start") > order.indexOf("set"));
        assert.equal((await app.listSnapshots())[0].kind, "config");

        const { MentionColors, ClientTheme, AutoCorrect, ViewIcons, Core, Hidden, SomeAPI, MyOwn } = app.plugins;
        assert.deepEqual([MentionColors.mode, MentionColors.animated, MentionColors.blockedWords, ClientTheme.enabled, ClientTheme.nitro], ["bold", false, "my ex", true, true]);
        assert.deepEqual([AutoCorrect.enabled, ViewIcons.enabled, MyOwn.enabled], Array(3).fill(!onlyThis));
        assert.deepEqual([Core.enabled, Hidden.enabled, SomeAPI.enabled], [true, true, true]);

        await app.restoreSnapshot((await app.listSnapshots())[0].id);
        assert.deepEqual(plain(app.plugins), before);
    }
});

test("nothing changes when the setup can't be saved first", async () => {
    const app = setup();
    const before = plain(app.plugins);
    app.mocks["@api/DataStore"].set = async () => { throw new Error("QuotaExceededError"); };
    await assert.rejects(app.applyConfig(app.planConfig(config(["ClientTheme", "MentionColors"], { MentionColors: { mode: "bold" } })), true), /couldn't be saved, so nothing was changed/);
    assert.equal(app.calls.some(([name]) => ["set", "start", "stop"].includes(name)), false);
    assert.deepEqual(plain(app.plugins), before);
});

test("a plugin that fails while it's switched doesn't leave the config half applied", async () => {
    const app = setup();
    for (const name of ["AutoCorrect", "ClientTheme"]) app.listeners[`${name}.enabled`] = () => { throw new TypeError("Reflect.get called on non-object"); };
    await app.applyConfig(app.planConfig(config(["ClientTheme", "MessageCleaner"], { MessageCleaner: { delay: 900 } })), true);
    assert.deepEqual(Object.keys(app.plugins).filter(name => app.plugins[name].enabled), ["ClientTheme", "MessageCleaner", "Hidden", "Core", "SomeAPI"]);
    assert.equal(app.plugins.MessageCleaner.delay, 900);
});

test("a restart is asked for only when a plugin or setting needs one", async () => {
    const use = async (on, settings, prepare) => {
        const app = setup();
        prepare?.(app);
        return app.applyConfig(app.planConfig(config(on, settings)), false);
    };
    assert.equal(await use(["ClientTheme"]), false);
    assert.equal(await use(["MessageCleaner"]), true);
    assert.equal(await use(["MentionColors"], { MentionColors: { animated: false } }), false);
    assert.equal(await use(["MentionColors"], { MentionColors: { restarts: true } }), true);
    assert.equal(await use(["MentionColors", "ClientTheme"], { MentionColors: { animated: false } }, app => {
        app.listeners["MentionColors.animated"] = () => { throw new Error("not while running"); };
    }), true);
});

test("sharing posts exactly what the preview shows, once Share is clicked", async () => {
    const app = setup({ stored: { MentionColors: { mode: "bold" } }, state: ["Daily *setup*"] });
    app.openShareModal();
    assert.equal(app.posted.length, 0);

    const modal = render(app.modals[0]);
    const { title, actions } = modal.props;
    const [cancel, share] = actions;
    assert.deepEqual([title, cancel.text, share.text, share.disabled], ["Share in #configs?", "Cancel", "Share", false]);
    const shown = texts(modal);
    await share.onClick();

    const [{ url, body }] = app.posted;
    assert.equal(url, `/channels/${CHANNEL}/messages`);
    assert.deepEqual(body.allowed_mentions, { parse: [] });
    assert.deepEqual(body.attachments, [{ id: "0", filename: "moggcord-config.json", uploaded_filename: "uploads/1/moggcord-config.json" }]);
    for (const line of body.content.split("\n")) assert.ok(shown.includes(line.replace(/^(?:###|-#) /, "")), line);
    assert.ok(shown.includes(await app.uploaded.text()));
    assert.equal(app.parseConfig(await app.uploaded.text()).name, "Daily setup");
    assert.deepEqual(app.calls.slice(-2), [["toast", "success", "Shared in #configs"], ["open", CHANNEL]]);

    const unnamed = setup({ state: [" ** "] });
    unnamed.openShareModal();
    assert.equal(render(unnamed.modals[0]).props.actions[1].disabled, true);
});

test("sharing without the right to post, to send files or to join explains what to do", async () => {
    const stranger = setup({ isMember: false });
    stranger.openShareModal();
    assert.deepEqual(stranger.calls.pop(), ["alert", "Join the Moggcord server first", "Shares are posted in the Moggcord server. Join it, then share again."]);
    await stranger.alert.onConfirm();
    assert.deepEqual(stranger.calls.pop(), ["invite", "moggcord"]);
    stranger.openConfigs();
    assert.equal(stranger.calls.pop()[2], "Configs are shared in the Moggcord server. Join it, then try again.");

    for (const [permissions, problem] of [[[], /finish joining first/], [["VIEW_CHANNEL"], /can't post in #configs/]]) {
        const app = setup({ permissions });
        app.openShareModal();
        assert.match(app.calls.pop()[2], problem);
        assert.equal(app.modals.length, 0);
    }
    const reader = setup({ permissions: ["VIEW_CHANNEL"] });
    reader.openConfigs();
    assert.deepEqual(reader.calls.pop(), ["open", CHANNEL]);

    const noFiles = setup({ permissions: ["VIEW_CHANNEL", "SEND_MESSAGES"], stored: { MentionColors: { mode: "bold" } }, state: ["Text"] });
    noFiles.openShareModal();
    const modal = render(noFiles.modals[0]);
    await modal.props.actions[1].onClick();
    const [{ body }] = noFiles.posted;
    assert.deepEqual(body.attachments, []);
    assert.ok(texts(modal).includes(body.content));
    assert.deepEqual(plain(noFiles.parseConfigMessage(body.content).payload.settings), { MentionColors: { mode: "bold" } });
});

test("in a forum a config becomes a post of its own, with the tag for PCs", async () => {
    const tags = [{ id: "1", name: "Mobile" }, { id: "2", name: "Staff PC", moderated: true }, { id: "3", name: "Desktop" }];
    const share = async (availableTags, flags) => {
        const app = setup({ channel: { type: 15, flags, availableTags, isForumLikeChannel: () => true } });
        const channel = app.findConfigsChannel(true);
        await app.postConfig(channel, "Daily", app.writeMessage(app.draftConfig("Daily"), channel));
        return app.posted[0];
    };
    const { url, query, body } = await share(tags, 0);
    assert.equal(url, `/channels/${CHANNEL}/threads`);
    assert.deepEqual(query, { use_nested_fields: true });
    assert.deepEqual([body.name, body.applied_tags, body.auto_archive_duration, body.message.attachments.length], ["Daily", ["3"], 4320, 1]);
    assert.deepEqual((await share(tags.slice(0, 1), 0)).body.applied_tags, []);
    assert.deepEqual((await share(tags.slice(0, 1), 16)).body.applied_tags, ["1"]);
    assert.deepEqual((await share(undefined, 0)).body.applied_tags, []);
});

test("a post that fails stays open with the reason", async () => {
    for (const [posts, reason] of [
        [{ error: { status: 429, body: { retry_after: 12.3 } } }, "You can post in #configs again in 13 seconds."],
        [{ error: { status: 429, body: { retry_after: 21600 } } }, "You can post in #configs again in 360 minutes."],
        [{ error: { status: 403, body: { message: "Missing Permissions" } } }, "Couldn't share your config: Missing Permissions"],
        [{ failUpload: true }, "Couldn't share your config: The file couldn't be uploaded. Check your connection, then try again."]
    ]) {
        const app = setup({ posts, state: ["Daily"] });
        app.openShareModal();
        await render(app.modals[0]).props.actions[1].onClick();
        assert.deepEqual(app.calls.slice(-2), [["state", reason], ["state", false]]);
        assert.equal(app.posted.length, 0);
    }
});

test("config files are loaded only from Discord, also after their link has run out", async () => {
    const fresh = "https://cdn.discordapp.com/attachments/1/2/moggcord-config.json?ex=2";
    const app = setup({ files: { [fresh]: "new", refreshed: fresh } });
    assert.equal(await app.loadConfigFile(file), "new");
    assert.deepEqual(app.fetched, [file.url, fresh]);

    for (const attachment of [{ ...file, url: "https://evil.example/attachments/1/2/moggcord-config.json" }, { ...file, url: "https://cdn.discordapp.com.evil.example/attachments/1" }, { ...file, url: "http://cdn.discordapp.com/attachments/1" }, { ...file, size: 256 * 1024 + 1 }]) {
        const app = setup();
        await assert.rejects(app.loadConfigFile(attachment), /isn't a Moggcord config/);
        assert.equal(app.fetched.length, 0);
    }
    const away = setup({ files: { refreshed: "https://evil.example/x" } });
    await assert.rejects(away.loadConfigFile(file), /couldn't be loaded/);
    assert.deepEqual(away.fetched, [file.url]);
});

test("the dialog lists every change with old and new values, and offers what makes sense", () => {
    const open = (payload, options) => {
        const app = setup(options);
        app.openConfig({ name: "Daily", payload });
        return { app, modal: app.modals[0] && render(app.modals[0]) };
    };
    const { modal } = open(config(["MessageCleaner", "MentionColors", "Gone"], { MessageCleaner: { delay: 100 }, MentionColors: { mode: "bold", animated: false, directColor: "" } }), {});
    const shown = texts(modal).join("");
    assert.equal(modal.props.title, "Use Daily?");
    for (const part of ["Turns on (1)MessageCleaner", "Discord can suspend accounts for theseMessageCleaner: It deletes many messages in a row.", "Changes settings of (2)", "Delay: 500 → 100", "Mode: Choice soft → Choice bold", "Animated: On → Off", "Direct Color: #ff0000 → Empty", "On now, but not in it (3)AutoCorrect, MyOwn, ViewIcons", "Not in your Moggcord (1)Gone"]) assert.ok(shown.includes(part), `${part}\n${shown}`);
    assert.deepEqual(plain(modal.props.actions.map(({ text, variant }) => [text, variant])), [["Cancel", "secondary"], ["Use only this (turns off 3)", "secondary"], ["Add to my setup", "primary"]]);

    const only = open(config(["MentionColors"]), {});
    assert.deepEqual(plain(only.modal.props.actions.map(({ text, variant }) => [text, variant])), [["Cancel", "secondary"], ["Use only this (turns off 3)", "primary"]]);
    const all = ["AutoCorrect", "ClientTheme", "MentionColors", "ViewIcons"];
    const add = open(config(all), { on: { ...ON, MyOwn: false } });
    assert.deepEqual(plain(add.modal.props.actions.map(({ text, variant }) => [text, variant])), [["Cancel", "secondary"], ["Use this config", "primary"]]);

    const same = open(config(all.toSpliced(1, 1)), { on: { ...ON, MyOwn: false } });
    assert.equal(same.modal, undefined);
    assert.deepEqual(same.app.calls, [["toast", "success", "You already use this setup"]]);

    const alreadyOn = open(config(["MessageCleaner"], { MessageCleaner: { delay: 100, enabled: false } }), { on: { ...ON, MessageCleaner: true } });
    assert.match(texts(alreadyOn.modal).join(""), /^Discord can suspend accounts for theseMessageCleaner: .+Changes settings of \(1\)MessageCleanerDelay: 500 → 100On now/);
});

test("each button does what it says", async () => {
    for (const [button, on] of [["Cancel", ["MentionColors", "AutoCorrect", "ViewIcons", "MyOwn"]], ["Add to my setup", ["ClientTheme", "MentionColors", "AutoCorrect", "ViewIcons", "MyOwn"]], ["Use only this (turns off 4)", ["ClientTheme"]]]) {
        const app = setup();
        app.openConfig({ name: "Daily", payload: config(["ClientTheme"]) });
        await render(app.modals[0]).props.actions.find(({ text }) => text === button).onClick();
        assert.deepEqual(Object.keys(app.plugins).filter(name => app.plugins[name].enabled && !["Hidden", "Core", "SomeAPI"].includes(name)), on, button);
        assert.equal((await app.listSnapshots()).length, button === "Cancel" ? 0 : 1, button);
        assert.equal(app.calls.filter(([name]) => name === "close").length, 1, button);
    }
});

test("text that isn't a config is refused with the reason", () => {
    const { readConfig, MAX_CONFIG_SIZE } = setup();
    assert.throws(() => readConfig("hello"), /isn't a Moggcord config/);
    assert.equal(readConfig(JSON.stringify(config(["MentionColors"]))).payload.app, "pc");
    assert.throws(() => readConfig(JSON.stringify(config(["MentionColors"])).padEnd(MAX_CONFIG_SIZE + 1)), /isn't a Moggcord config/);
    assert.throws(() => readConfig("{\"settings\":{\"plugins\":{}},\"quickCss\":\"\"}"), /This is a backup, not a config/);
});

test("in the chat a PC config gets a button where its file or text was", async () => {
    const app = setup();
    const { plugin, POST_HINT } = app;
    const buttonOf = message => render(plugin.renderMessageAccessory({ message }));
    const post = message(`### 🧩 Daily\n1 plugin for Moggcord PC\nViewIcons\n${POST_HINT}`, [{ filename: "cat.png" }, file]);

    const shown = plugin.hideConfig(post);
    assert.equal(shown.content, "### 🧩 Daily\n1 plugin for Moggcord PC\nViewIcons");
    assert.deepEqual(shown.attachments.map(({ filename }) => filename), ["cat.png"]);
    assert.equal(shown.isMessage, true);
    assert.equal(post.attachments.length, 2);
    assert.equal(plugin.hideConfig(post), shown);
    assert.equal(plugin.hideConfig(shown), shown);
    assert.deepEqual(texts(buttonOf(shown)), ["Use this config"]);
    const translated = Object.assign(Object.create(Object.getPrototypeOf(shown)), shown, { content: "### 🧩 Täglich" });
    assert.deepEqual(texts(buttonOf(translated)), ["Use this config"]);

    const { text } = app.configText(app.draftConfig("Daily"));
    const shared = message(`my setup\n${text}`);
    assert.equal(plugin.hideConfig(shared).content, "my setup\n### 🧩 Daily\n3 plugins for Moggcord PC\nAutoCorrect, MentionColors, ViewIcons");
    assert.deepEqual(texts(buttonOf(plugin.hideConfig(shared))), ["Use this config"]);
    const mine = message(text, [], ME);
    assert.equal(plugin.hideConfig(mine), mine);
    assert.deepEqual(texts(buttonOf(mine)), ["Use this config"]);

    const own = message("my own words", [file]);
    assert.equal(plugin.hideConfig(own), own);
    assert.deepEqual(texts(buttonOf(own)), ["Use this config"]);

    app.isStealth = true;
    const quiet = message(post.content, [file]);
    assert.equal(plugin.hideConfig(quiet), quiet);
});

test("phone configs and other messages stay as they are, without a button", () => {
    const { plugin } = setup();
    const phonePost = message("### 🧩 Daily\n1 plugin for Moggcord Mobile\n-# Open this in Moggcord Mobile and tap \"Use this config\".", [file]);
    const phoneText = message("🧩 **Moggcord config: x**\n```moggcord-config\n{\"v\":1,\"app\":\"mobile\",\"on\":[\"smooth-type\"]}\n```");
    for (const post of [phonePost, phoneText, message("hello"), message("", [{ filename: "cat.png" }])]) {
        assert.equal(plugin.hideConfig(post), post);
        assert.equal(render(plugin.renderMessageAccessory({ message: post })), null);
    }
});

test("a broken or hostile config in the chat never stops a message from showing", () => {
    const { plugin } = setup();
    const odd = [null, 5, "x", [], [["ViewIcons"]], [{}], [null], ["constructor"], { length: 3 }, "__proto__", true];
    const payloads = odd.flatMap(on => odd.map(settings => ({ v: 1, app: "pc", on, settings, name: on })));
    for (const payload of [...payloads, {}, [], null, { v: "1", app: "pc" }]) {
        const post = message(`\`\`\`moggcord-config\n${JSON.stringify(payload)}\n\`\`\``);
        assert.doesNotThrow(() => plugin.hideConfig(post), JSON.stringify(payload));
        assert.doesNotThrow(() => render(plugin.renderMessageAccessory({ message: post })), JSON.stringify(payload));
    }
    assert.equal(plugin.hideConfig(undefined), undefined);
    assert.deepEqual(plain(plugin.hideConfig({ id: "1" })), { id: "1" });
});

test("the button loads the file and opens the dialog, or says why it can't", async () => {
    const click = async text => {
        const app = setup({ files: { [file.url]: text } });
        await render(app.plugin.renderMessageAccessory({ message: message("look", [file]) })).props.onClick();
        return app;
    };
    assert.equal((await click(JSON.stringify(config(["ClientTheme"])))).modals.length, 1);
    for (const [text, reason] of [["nope", /isn't a Moggcord config/], [JSON.stringify(config(["x"], {}, { app: "mobile" })), /on phones/], [undefined, /couldn't be loaded/]]) {
        const app = await click(text);
        assert.equal(app.modals.length, 0);
        const [, type, message] = app.calls.find(([name]) => name === "toast");
        assert.equal(type, "failure");
        assert.match(message, reason);
        assert.deepEqual(app.calls.at(-1), ["state", false]);
    }
});

test("hiding profiles, hiding configs and translating work on the same message, in that order", () => {
    const { plugin, canonicalizeMatch, canonicalizeReplace } = setup();
    const patchesOf = path => {
        const source = readFileSync(path, "utf8");
        return [...source.slice(source.indexOf("CUSTOM_GIFT")).matchAll(/match: \/(.+)\/g?,\s+replace: "(\$&\$1\.message=[^\n]+)",?\n/g)].slice(0, 1)
            .map(([, match, replace]) => ({ match: new RegExp(match), replace }));
    };
    const all = [["ConfigSharing", [plugin.patches[0].replacement]], ["MessageTranslate", patchesOf("src/plugins/messageTranslate/index.tsx")], ["CustomProfile", patchesOf("src/moggcordplugins/customProfile/index.tsx")]];
    const discord = "let a=r.memo(function(e){let{channel:t,message:n}=e});b=r.memo(function(e){let t,n,{id:l,message:i,message:{id:s},channel:o}=e;return i.type===m.CUSTOM_GIFT?\"\":i})";
    for (const names of [["ConfigSharing"], ["ConfigSharing", "MessageTranslate"], ["ConfigSharing", "CustomProfile"], ["MessageTranslate", "CustomProfile"], ["ConfigSharing", "MessageTranslate", "CustomProfile"]]) {
        let code = discord;
        for (const [name, patches] of all) if (names.includes(name)) {
            assert.equal(patches.length, 1, name);
            const next = code.replace(canonicalizeMatch(patches[0].match), canonicalizeReplace(patches[0].replace, name));
            assert.notEqual(next, code, `${name} with ${names}`);
            code = next;
        }
        const order = [...code.matchAll(/(\w+)\.(?:hideConfig|transformMessage|hideProfileMessage)\(/g)].map(([, name]) => name);
        assert.deepEqual(order, ["CustomProfile", "ConfigSharing", "MessageTranslate"].filter(name => names.includes(name)));
    }
});

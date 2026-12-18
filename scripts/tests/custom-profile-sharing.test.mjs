/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ME = "111111111111111111";
const CHANNEL = "1578555382291238993";
const GUILD = "1508856416138694686";
const PICTURE = "https://cdn.discordapp.com/attachments/1/2/avatar.jpg?ex=1&";
const plain = value => JSON.parse(JSON.stringify(value));

// The sharing module, with Discord's stores and requests stood in for
const { outputFiles: [bundle] } = await build({
    entryPoints: [fileURLToPath(new URL("../../src/moggcordplugins/customProfile/sharing.ts", import.meta.url))],
    bundle: true, write: false, format: "cjs", platform: "neutral", target: "es2022", logLevel: "silent",
    plugins: [{
        name: "stand-ins",
        setup(context) {
            const standIns = ["@api/index", "@utils/Logger", "@utils/i18n", "@vencord/discord-types/enums", "@webpack/common"];
            context.onResolve({ filter: /^@/ }, args => standIns.includes(args.path) ? { path: args.path, namespace: "stand-in" } : undefined);
            context.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ contents: "module.exports = globalThis.standIns;", loader: "js" }));
        }
    }]
});

async function sharing({ channel = [], published, local = null, adopt, downloads = {} } = {}) {
    const state = { local, adopted: [], posts: [], deletes: [], listeners: new Map(), store: new Map() };
    if (published) state.store.set("CustomProfile_published_v1", published);
    const timers = [];
    const standIns = {
        DataStore: { get: async key => state.store.get(key), set: async (key, value) => { state.store.set(key, plain(value)); } },
        Logger: class { warn(...args) { throw args.at(-1); } error(...args) { throw args.at(-1); } },
        t: text => text,
        CloudUploadPlatform: { WEB: 0 },
        CloudUploader: class { },
        Constants: { Endpoints: { MESSAGES: id => `/channels/${id}/messages`, MESSAGE: (id, message) => `/channels/${id}/messages/${message}` } },
        FluxDispatcher: {
            subscribe: (type, listener) => state.listeners.set(type, listener),
            unsubscribe: type => state.listeners.delete(type)
        },
        GuildStore: { getGuild: id => id === GUILD ? { id } : undefined },
        ReadStateStore: { lastMessageId: () => null },
        RestAPI: {
            async get({ query }) {
                return { body: query.after ? channel.filter(message => BigInt(message.id) > BigInt(query.after)) : channel };
            },
            async post({ body }) {
                state.posts.push(body);
                return { body: { id: "900000000000000000", content: body.content } };
            },
            async del({ url }) { state.deletes.push(url); }
        }
    };
    const context = vm.createContext({
        globalThis: undefined, module: { exports: {} }, console, atob, File, Uint8Array,
        setTimeout: callback => timers.push(callback), clearTimeout() { }, setInterval: () => 0, clearInterval() { },
        async fetch(url) {
            if (!(url in downloads)) return { ok: false, status: 404 };
            return { ok: true, blob: async () => ({ data: downloads[url] }) };
        },
        FileReader: class {
            readAsDataURL(blob) { this.result = blob.data; this.onload(); }
        }
    });
    context.globalThis = context;
    context.standIns = standIns;
    context.exports = context.module.exports;
    vm.runInContext(bundle.text, context);
    const api = context.module.exports;
    await api.startSharing(() => { }, {
        read: true,
        mine: () => ({ id: ME, data: state.local }),
        adopt: adopt ?? (data => { state.adopted.push(plain(data)); if (data) state.local = data; else state.local = null; return true; })
    });
    return { api, state, sync: () => timers.splice(0).reduce((done, timer) => done.then(timer), Promise.resolve()).then(() => api.stopSharing()) };
}

/** Runs the first read the module schedules, without leaving its timers behind */
async function readChannel(shared) {
    const { api } = shared;
    // The first read is scheduled; the profile that goes out is checked 20 s after Discord connects
    await new Promise(resolve => setImmediate(resolve));
    return api;
}

test("a profile saved on a phone is taken in on the PC, with its pictures kept, and followed until it's taken back", async () => {
    const channel = [{ id: "600000000000000000", author: { id: ME }, content: 'mcp1 {"bio":"from the phone","avatar":"att:avatar.jpg"}', attachments: [{ filename: "avatar.jpg", url: PICTURE }] }];
    const shared = await sharing({ channel, downloads: { [PICTURE]: "data:image/jpeg;base64,/9j/" } });
    await readChannel(shared);
    await shared.sync();
    assert.deepEqual(shared.state.adopted, [{ bio: "from the phone", avatar: "data:image/jpeg;base64,/9j/" }]);
    assert.equal(shared.state.store.get("CustomProfile_published_v1")[ME].m, "600000000000000000");
    assert.equal(shared.state.posts.length, 0, "nothing goes out again");
});

test("live messages from the phone keep the PC's profile the same, and taking it back turns it off here", async () => {
    const shared = await sharing({ channel: [{ id: "600000000000000000", author: { id: ME }, content: 'mcp1 {"bio":"first"}' }] });
    await readChannel(shared);
    const { api, state } = shared;
    await shared.sync();
    await api.startSharing(() => { }, { read: true, mine: () => ({ id: ME, data: state.local }), adopt: data => { state.adopted.push(plain(data)); state.local = data; return true; } });
    state.listeners.get("MESSAGE_CREATE")({ channelId: CHANNEL, message: { id: "600000000000000001", author: { id: ME }, content: 'mcp1 {"bio":"second"}' } });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(state.adopted.at(-1), { bio: "second" });
    state.listeners.get("MESSAGE_DELETE")({ channelId: CHANNEL, id: "600000000000000001" });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.adopted.at(-1), null);
    api.stopSharing();
});

test("the PC keeps a change that hasn't gone out and a copied look", async () => {
    const channel = [{ id: "600000000000000000", author: { id: ME }, content: 'mcp1 {"bio":"from the phone"}' }];
    const waiting = await sharing({ channel, local: { bio: "saved on the PC" } });
    await readChannel(waiting);
    await waiting.sync();
    assert.deepEqual(waiting.state.adopted, []);

    const copied = await sharing({ channel, adopt: () => false });
    await readChannel(copied);
    await copied.sync();
    assert.equal(copied.state.store.get("CustomProfile_published_v1"), undefined);
});

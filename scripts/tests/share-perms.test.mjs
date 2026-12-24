/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { transform } from "esbuild";

const { code } = await transform(await readFile("src/moggcordplugins/sharePerms/index.tsx", "utf8"), { loader: "tsx", format: "cjs" });

const friend = "200000000000000002", guild = "300000000000000003", target = "400000000000000004";

function setup(entry) {
    const requests = [], replies = [];
    const store = {
        sharedUsers: JSON.stringify([{ id: friend, guildId: guild, channelId: "", permissions: "kick", validUntil: "0", startTime: 1, prefix: "+", maxUses: 0, uses: 0, ...entry }]),
        logs: "[]"
    };
    const RestAPI = Object.fromEntries(["patch", "put", "del"].map(method => [method, async ({ url }) => {
        requests.push(`${method} ${new URL(`https://discord.com/api/v9${url}`).pathname.slice("/api/v9".length)}`);
        await new Promise(resolve => setImmediate(resolve));
    }]));
    const roles = [];
    const imports = {
        "@api/Settings": { definePluginSettings: () => ({ store }) },
        "@api/Commands": { sendBotMessage: (_, { content }) => replies.push(content) },
        "@api/HeaderBar": {},
        "@utils/types": { __esModule: true, default: definition => definition, OptionType: {} },
        "@utils/modal": {},
        "@components/Icons": {},
        "@webpack": { findByPropsLazy: () => ({ getMember: () => ({ roles: [] }), updateMemberRoles: async (...args) => roles.push(args) }) },
        "@webpack/common": { RestAPI, ChannelStore: { getChannel: () => ({ type: 0, guild_id: guild }) }, FluxDispatcher: {}, React: {} }
    };
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, require: name => imports[name], console: { error() {} }, setImmediate });
    const plugin = module.exports.default;
    const send = content => plugin.onMessage({ message: { author: { id: friend }, channel_id: "1", content } });
    return { store, requests, replies, roles, send };
}

test("a shared right only ever reaches the member it was used on", async () => {
    const kick = setup();
    await kick.send(`+kick <@${target}>`);
    await kick.send(`+kick ${target}`);
    assert.deepEqual(kick.requests, Array(2).fill(`del /guilds/${guild}/members/${target}`));

    for (const argument of ["../../../channels/500000000000000005", `${target}/../../../channels/1`, `<@${target}>/x`, "@everyone", ""]) await kick.send(`+kick ${argument}`);
    assert.equal(kick.requests.length, 2);
    assert.equal(kick.replies.filter(reply => reply.includes("Use a mention or an ID.")).length, 5);

    const ban = setup({ permissions: "ban" });
    await ban.send(`+ban ../members/${friend}/roles/600000000000000006`);
    assert.deepEqual(ban.requests, []);
});

test("role mentions work for adding a role", async () => {
    const { send, roles } = setup({ permissions: "add_role" });
    await send(`+addrole <@${target}> <@&600000000000000006>`);
    assert.equal(roles.length, 1);
    assert.deepEqual(Array.from(roles[0][2]), ["600000000000000006"]);
});

test("a use limit holds when commands arrive at the same time", async () => {
    const { send, requests, store } = setup({ maxUses: 1 });
    await Promise.all([send(`+kick ${target}`), send(`+kick ${target}`), send(`+kick ${target}`)]);
    assert.equal(requests.length, 1);
    assert.equal(JSON.parse(store.sharedUsers)[0].usesMap.kick, 1);
});

test("access taken away during a command stays gone", async () => {
    const { send, store } = setup();
    const running = send(`+kick ${target}`);
    await Promise.resolve();
    store.sharedUsers = "[]";
    await running;
    assert.equal(store.sharedUsers, "[]");
});

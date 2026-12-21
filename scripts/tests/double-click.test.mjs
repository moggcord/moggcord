/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

const src = fileURLToPath(new URL("../../src/", import.meta.url));

// Both plugins in one bundle, so they share DoubleClickToEdit as in the client; everything else is a stub
const bundled = build({
    stdin: {
        contents: 'export { default as edit } from "@moggcordplugins/doubleClickToEdit";\n'
            + 'export { default as reply } from "@moggcordplugins/doubleClickToReply";',
        resolveDir: src, loader: "ts",
    },
    bundle: true, write: false, format: "cjs", platform: "neutral",
    plugins: [{
        name: "stubs",
        setup(b) {
            b.onResolve({ filter: /^@moggcordplugins\// }, ({ path }) => {
                const base = src + path.replace("@moggcordplugins/", "moggcordplugins/");
                return { path: [`${base}.ts`, `${base}/index.ts`].find(existsSync) };
            });
            b.onResolve({ filter: /^@/ }, ({ path }) => ({ path, external: true }));
        },
    }],
}).then(r => r.outputFiles[0].text);

const BOTH = ["DoubleClickToEdit", "DoubleClickToReply"];

async function load({ enabled = BOTH, editing = false, sendable = true, mentionPlugin } = {}) {
    const calls = [];
    const plugins = new Set(enabled);
    const clickActions = { doubleClickAction: "EDIT", doubleClickOthersAction: "REPLY", doubleClickModifier: "NONE", disableInDms: false, disableInSystemDms: true };
    const definePluginSettings = defs => ({
        store: Object.fromEntries(Object.entries(defs).map(([key, def]) => [key, def.default ?? def.options?.find(o => o.default)?.value])),
    });
    const imports = {
        "@api/PluginManager": { isPluginEnabled: name => plugins.has(name) },
        "@api/Settings": { definePluginSettings },
        "@plugins/messageClickActions": { settings: { store: clickActions } },
        "@plugins/noReplyMention": { __esModule: true, default: { name: "NoReplyMention", shouldMention: mentionPlugin } },
        "@utils/types": { __esModule: true, default: plugin => plugin, OptionType: { BOOLEAN: 3, SELECT: 4 } },
        "@vencord/discord-types/enums": { MessageFlags: { EPHEMERAL: 1 << 6, IS_VOICE_MESSAGE: 1 << 13 }, MessageType: { DEFAULT: 0, REPLY: 19 } },
        "@webpack/common": {
            AuthenticationStore: { getId: () => "me" },
            EditMessageStore: { isEditing: () => editing },
            MessageActions: { startEditMessage: (...args) => calls.push(["edit", ...args]) },
            FluxDispatcher: { dispatch: action => calls.push(["dispatch", action]) },
            ComponentDispatch: { dispatch: (...args) => calls.push(["component", ...args]) },
            MessageTypeSets: { REPLYABLE: new Set([0, 19]) },
            PermissionsBits: { SEND_MESSAGES: 1n << 11n },
            PermissionStore: { can: () => sendable },
        },
    };
    const module = { exports: {} };
    vm.runInNewContext(await bundled, {
        module, exports: module.exports,
        Node: { TEXT_NODE: 3 },
        window: { getSelection: () => ({ removeAllRanges: () => calls.push(["unselect"]) }) },
        require: name => {
            assert(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
            return imports[name];
        },
    });
    return { ...module.exports, calls, clickActions, plugins };
}

const guild = { id: "channel", guild_id: "guild", isPrivate: () => false, isDM: () => false, isSystemDM: () => false };
const dm = { id: "dm", guild_id: null, isPrivate: () => true, isDM: () => true, isSystemDM: () => false };

const message = ({ author = "me", type = 0, state = "SENT", flags = 0, poll = null, snapshots = [], deleted } = {}) => ({
    id: "message", author: { id: author }, type, state, content: "hello", poll, messageSnapshots: snapshots, deleted,
    hasFlag: flag => (flags & flag) === flag,
});

const click = ({ detail = 2, shift = false, ctrl = false, alt = false, inside = false } = {}) => ({
    detail, button: 0, shiftKey: shift, ctrlKey: ctrl, metaKey: false, altKey: alt, prevented: false,
    target: { nodeType: 1, closest: () => inside ? {} : null },
    preventDefault() { this.prevented = true; },
});

test("DoubleClickToEdit edits your own message on a double-click", async () => {
    const { edit, calls } = await load();
    const event = click();
    edit.onMessageClick(message(), guild, event);
    assert.equal(JSON.stringify(calls), '[["edit","channel","message","hello"]]');
    assert.equal(event.prevented, true);
});

test("DoubleClickToEdit leaves single and triple clicks, other people's and uneditable messages, and clickable parts alone", async () => {
    const { edit, calls } = await load();
    edit.onMessageClick(message(), guild, click({ detail: 1 }));
    edit.onMessageClick(message(), guild, click({ detail: 3 }));
    edit.onMessageClick(message(), guild, click({ inside: true }));
    edit.onMessageClick(message(), guild, click({ ctrl: true }));
    for (const msg of [
        message({ author: "someone" }), message({ type: 7 }), message({ state: "SENDING" }), message({ deleted: true }),
        message({ flags: 1 << 13 }), message({ poll: {} }), message({ snapshots: [{}] }),
    ]) edit.onMessageClick(msg, guild, click());
    assert.deepEqual(calls, []);

    const busy = await load({ editing: true });
    busy.edit.onMessageClick(message(), guild, click());
    assert.deepEqual(busy.calls, []);
});

test("DoubleClickToEdit can need a key held", async () => {
    const { edit, calls } = await load();
    edit.settings.store.modifier = "SHIFT";
    edit.onMessageClick(message(), guild, click());
    assert.equal(calls.length, 0);
    edit.onMessageClick(message(), guild, click({ shift: true }));
    assert.equal(calls.length, 1);
});

test("DoubleClickToReply replies to someone else's message and focuses the text box", async () => {
    const { reply, calls } = await load();
    const msg = message({ author: "someone" });
    const event = click();
    reply.onMessageClick(msg, guild, event);
    const [[, action], focus, unselect] = calls;
    assert.equal(action.type, "CREATE_PENDING_REPLY");
    assert.equal(action.message, msg);
    assert.equal(action.channel, guild);
    assert.equal(action.shouldMention, true);
    assert.equal(action.showMentionToggle, true);
    assert.equal(JSON.stringify(focus), '["component","FOCUS_CHANNEL_TEXT_AREA",{"channelId":"channel"}]');
    assert.equal(JSON.stringify(unselect), '["unselect"]');
    assert.equal(event.prevented, true);
});

test("DoubleClickToReply flips the mention with Shift, has no toggle in DMs and can't reply where you can't send", async () => {
    const { reply, calls } = await load();
    const msg = message({ author: "someone" });
    reply.onMessageClick(msg, guild, click({ shift: true }));
    reply.settings.store.mention = false;
    reply.onMessageClick(msg, guild, click());
    reply.onMessageClick(msg, guild, click({ shift: true }));
    reply.onMessageClick(msg, dm, click());
    const replies = calls.filter(([kind]) => kind === "dispatch").map(([, a]) => [a.shouldMention, a.showMentionToggle]);
    assert.equal(JSON.stringify(replies), "[[false,true],[false,true],[true,true],[false,false]]");

    const muted = await load({ sendable: false });
    muted.reply.onMessageClick(msg, guild, click());
    muted.reply.onMessageClick(message({ author: "someone", flags: 1 << 6 }), guild, click());
    assert.deepEqual(muted.calls, []);
});

test("DoubleClickToReply leaves your own messages to DoubleClickToEdit while it's on", async () => {
    const both = await load();
    both.reply.onMessageClick(message(), guild, click());
    assert.deepEqual(both.calls, []);
    // A voice message can't be edited, so it's replied to
    both.reply.onMessageClick(message({ flags: 1 << 13 }), guild, click());
    const [[, action]] = both.calls;
    assert.equal(JSON.stringify([action.shouldMention, action.showMentionToggle]), "[false,false]");

    const replyOnly = await load({ enabled: ["DoubleClickToReply"] });
    replyOnly.reply.onMessageClick(message(), guild, click());
    assert.equal(replyOnly.calls[0][1].type, "CREATE_PENDING_REPLY");

    replyOnly.reply.settings.store.ownMessages = false;
    replyOnly.calls.length = 0;
    replyOnly.reply.onMessageClick(message(), guild, click());
    assert.deepEqual(replyOnly.calls, []);
});

test("Both leave a double-click to MessageClickActions when it has an action for it", async () => {
    const { edit, reply, calls, clickActions } = await load({ enabled: [...BOTH, "MessageClickActions"] });
    edit.onMessageClick(message(), guild, click());
    reply.onMessageClick(message({ author: "someone" }), guild, click());
    assert.deepEqual(calls, []);

    clickActions.doubleClickAction = "NONE";
    clickActions.doubleClickOthersAction = "NONE";
    edit.onMessageClick(message(), guild, click());
    reply.onMessageClick(message({ author: "someone" }), guild, click());
    assert.deepEqual(calls.map(([kind]) => kind), ["edit", "dispatch", "component", "unselect"]);
});

test("DoubleClickToReply asks NoReplyMention whether to mention when it's on", async () => {
    const asked = [];
    const { reply, calls } = await load({ enabled: [...BOTH, "NoReplyMention"], mentionPlugin: (msg, shift) => { asked.push(shift); return false; } });
    reply.onMessageClick(message({ author: "someone" }), guild, click({ shift: true }));
    assert.deepEqual(asked, [true]);
    assert.equal(calls[0][1].shouldMention, false);
});

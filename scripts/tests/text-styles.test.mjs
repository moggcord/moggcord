/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../../src/moggcordplugins/textStyles/index.ts", import.meta.url))],
    bundle: true, write: false, format: "cjs", platform: "neutral",
    plugins: [{ name: "stubs", setup: b => b.onResolve({ filter: /^@/ }, ({ path }) => ({ path, external: true })) }],
});
let options;
const module = { exports: {} };
vm.runInNewContext(outputFiles[0].text, {
    module, exports: module.exports,
    require: name => name === "@api/Settings"
        ? { definePluginSettings: definition => { ({ options } = definition.textStyle); return { store: { textStyle: "circled" } }; } }
        : { __esModule: true, default: plugin => plugin, OptionType: {} },
});
const { default: plugin, styleMessage } = module.exports;

test("Every style changes the letters and keeps everything else", () => {
    for (const { value } of options) {
        const styled = styleMessage("RN 1!", value);
        assert.notEqual(styled, "RN 1!", value);
        assert.ok(styled.endsWith(" 1!"), value);
        assert.ok(!styled.includes("undefined"), value);
    }
    assert.equal(styleMessage("Hello zoo", "circled"), "Ⓗⓔⓛⓛⓞ ⓩⓞⓞ");
    assert.equal(styleMessage("ab", "strikethrough"), "a\u0336b\u0336");
});

test("Links, mentions, emojis and timestamps stay as they are", () => {
    for (const kept of ["https://discord.com/a?b=c", "www.example.com", "@everyone", "@here", "<:cool:123>", "<a:cool:123>", "<@123>", "<@&123>", "<#123>", "<t:123:R>", "</play now:123>", "<id:customize>"])
        assert.equal(styleMessage(`a ${kept} b`, "circled"), `ⓐ ${kept} ⓑ`);
    assert.equal(styleMessage("a <b> c", "circled"), "ⓐ <ⓑ> ⓒ");
});

test("A message that would get too long for Discord is sent unchanged", () => {
    assert.equal(styleMessage("a".repeat(200), "zalgo"), "a".repeat(200));
    assert.notEqual(styleMessage("a".repeat(100), "zalgo"), "a".repeat(100));
});

test("The plugin styles a message before it is sent", () => {
    const message = { content: "hi" };
    plugin.onBeforeMessageSend("1", message);
    assert.equal(message.content, "ⓗⓘ");
});

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { transform } from "esbuild";

const stickers = await transform(await readFile("src/plugins/moreStickers/stickers.ts", "utf8"), { loader: "ts", format: "cjs" });

test("a sticker pack from a file cannot overwrite other plugin data", async () => {
    const store = new Map();
    const imports = {
        "@api/DataStore": { get: async key => store.get(key), set: async (key, value) => { store.set(key, value); } },
        "./components": {},
        "./utils": { Mutex: class { lock = async () => () => {}; } }
    };
    const module = { exports: {} };
    vm.runInNewContext(stickers.code, { module, exports: module.exports, require: name => imports[name] });
    const { saveStickerPack } = module.exports;

    for (const id of ["ScheduledMessages_queue", "MoreStickers:Packs", "MoreStickers:RecentStickers", "", undefined])
        await assert.rejects(saveStickerPack({ id, title: "Cats", stickers: [] }));
    assert.equal(store.size, 0);

    for (const id of ["MoreStickers:Line:Pack:12", "MoreStickers:Line:Emoji-Pack:5ac", "Vencord-MoreStickers-Line-Pack-12"])
        await saveStickerPack({ id, title: "Cats", stickers: [] });
    assert.equal(store.get("MoreStickers:Packs").length, 3);
});

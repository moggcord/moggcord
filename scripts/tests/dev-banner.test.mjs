/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { transform } from "esbuild";

test("the developer banner names Moggcord rather than showing {equicordName}", async () => {
    const source = await readFile(new URL("../../src/plugins/discordDevBanner/components/makeDevBanner.tsx", import.meta.url), "utf8");
    const { code } = await transform(source, { loader: "tsx", format: "cjs", jsx: "transform" });
    const imports = {
        "@plugins/_core/settings": { __esModule: true, default: { chromiumVersion: "1", electronVersion: "2", getVersionInfo: () => "Desktop" } },
        "@plugins/_core/supportHelper": { detectClient: () => ({ name: "Moggcord", version: "1.0.0" }) },
        "@shared/vencordUserAgent": { gitHashShort: "e8ba157" },
        "@webpack/common": { React: { Fragment: "Fragment", createElement: () => null } },
        ".": { names: { stable: "Stable" }, settings: { store: { format: "{buildChannel} {buildNumber} | {equicordName} {equicordVersion} ({equicordHash})" } } },
    };
    const module = { exports: {} };
    vm.runInNewContext(code, {
        module, exports: module.exports, VERSION: "1.19.6",
        window: { GLOBAL_ENV: { RELEASE_CHANNEL: "stable", BUILD_NUMBER: "538700", VERSION_HASH: "9e6c9dd6abc" } },
        require: name => { assert(Object.hasOwn(imports, name), `Unexpected import: ${name}`); return imports[name]; },
    });
    assert.equal(module.exports.makeDevBanner(), "Stable 538700 | Moggcord 1.19.6 (e8ba157)");
});

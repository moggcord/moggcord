/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IconsDef } from "@moggcordplugins/iconViewer/types";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { cache, moduleListeners, search, wreq } from "@webpack";

export const iconsModule: IconsDef = {};

const ICON_NAME = /^[A-Z]\w*Icon$/;
const ICON_TABLE_KEY = "./AngleBracketsIcon.web.tsx";

let loadingAll: Promise<IconsDef> | undefined;

function takeIcons(exports: any) {
    if (exports == null || typeof exports !== "object") return;

    for (const key in exports) {
        if (key in iconsModule || !ICON_NAME.test(key)) continue;

        const icon = exports[key];
        if (typeof icon === "function") iconsModule[key] = icon;
    }
}

function isIconTable(exports: any) {
    return typeof exports === "function" && typeof exports.keys === "function" && exports.keys().includes(ICON_TABLE_KEY);
}

function findIconTable() {
    const id = Object.keys(search(`"${ICON_TABLE_KEY}"`))[0];
    if (id == null) return null;

    const table = wreq(id);
    return isIconTable(table) ? table : null;
}

export function loadAllIcons() {
    return loadingAll ??= (async () => {
        const table = findIconTable();
        if (table) await Promise.allSettled(table.keys().map(async (key: string) => takeIcons(await table(key))));

        return iconsModule;
    })();
}

export default definePlugin({
    name: "ConcatenatedModules",
    description: "Extract modules that have been concatenated by the bundler",
    authors: [Devs.Ven],

    required: true,

    start() {
        for (const id in cache) takeIcons(cache[id]?.exports);
        moduleListeners.add(takeIcons);
    },

    stop() {
        moduleListeners.delete(takeIcons);
    }
});

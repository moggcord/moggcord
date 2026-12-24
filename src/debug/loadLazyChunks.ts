/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { ModuleFactory } from "@vencord/discord-types/webpack";
import * as Webpack from "@webpack";
import { wreq } from "@webpack";
import { AnyModuleFactory } from "@webpack/types";
import pLimit from "p-limit";

function getWebpackChunkMap() {
    const sym = Symbol();
    let chunksMap: unknown = null;

    Object.defineProperty(Object.prototype, sym, {
        get() {
            chunksMap = this;
            return "";
        },
        configurable: true
    });

    wreq.u(sym);
    delete Object.prototype[sym];

    return chunksMap as Record<PropertyKey, string> | null;
}

let chunksAlreadyLoaded = false;

export async function loadLazyChunks() {
    const LazyChunkLoaderLogger = new Logger("LazyChunkLoader");

    if (chunksAlreadyLoaded) {
        LazyChunkLoaderLogger.log("Lazy chunks have already been loaded");
        return;
    }

    const queue = pLimit(50);
    const WORKER_ASSET_REGEX = /importScripts\(|self\.postMessage/;
    const JSON_CHUNK_REGEX = /^[^{]*\{[^{]*\{[\w$]+\.exports=JSON\.parse\('/;

    const chunkFileNameCache = new Map<PropertyKey, string>();
    function getChunkFileName(id: PropertyKey) {
        let fileName = chunkFileNameCache.get(id);
        if (fileName == null) chunkFileNameCache.set(id, fileName = wreq.u(id));
        return fileName;
    }

    const chunkLoads = new Map<PropertyKey, Promise<unknown>>();
    function loadChunk(id: PropertyKey) {
        let promise = chunkLoads.get(id);
        if (promise == null) chunkLoads.set(id, promise = wreq.e(id));
        return promise;
    }

    try {
        LazyChunkLoaderLogger.log("Loading all chunks...");

        const validChunks = new Set<PropertyKey>();
        const invalidChunks = new Set<PropertyKey>();
        const deferredRequires = new Set<PropertyKey>();

        const { promise: chunkSearchingDone, resolve: chunkSearchingDoneResolve } = Promise.withResolvers<void>();

        let pendingSearches = 0;

        const ChunkLoader = String.raw`[A-Za-z_$][\w$]*\.e\((?:"[^"]+?"|[\de]+?)\)`;
        const Identifier = String.raw`[A-Za-z_$][\w$]*`;
        const PromiseAllChunkLoad = String.raw`Promise\.all\(\[((?:${ChunkLoader},?)+)\]\)`;
        const CompleteThen = String.raw`\.then\(${Identifier}(?:\.${Identifier})?\.bind\(${Identifier},"?([^)]+?)"?(?:,[^)]+?)?\)\)`;
        const PartialThen = String.raw`\.then\(${Identifier}\.bind\(${Identifier},"?([^)]+?)"?\)\)`;
        const CompletePromiseRegex = new RegExp(`${PromiseAllChunkLoad}${CompleteThen}`, "y");
        const CompleteSingleRegex = new RegExp(`(${ChunkLoader})${CompleteThen}`, "y");
        const PartialPromiseRegex = new RegExp(`${PromiseAllChunkLoad}${PartialThen}`, "y");
        const PartialSingleRegex = new RegExp(`(${ChunkLoader})${PartialThen}`, "y");

        function findLazyChunkMatches(factoryCode: string, complete: boolean) {
            const promiseRegex = complete ? CompletePromiseRegex : PartialPromiseRegex;
            const singleRegex = complete ? CompleteSingleRegex : PartialSingleRegex;
            const matches: RegExpMatchArray[] = [];

            let index = 0;
            while ((index = factoryCode.indexOf("Promise.all([", index)) !== -1) {
                promiseRegex.lastIndex = index;
                const match = promiseRegex.exec(factoryCode);
                if (match) matches.push(match);
                index++;
            }

            index = 0;
            while ((index = factoryCode.indexOf(".e(", index)) !== -1) {
                let start = index;
                while (start > 0 && /[\w$]/.test(factoryCode[start - 1])) start--;

                if (start < index && /[A-Za-z_$]/.test(factoryCode[start])) {
                    singleRegex.lastIndex = start;
                    const match = singleRegex.exec(factoryCode);
                    if (match) matches.push(match);
                }

                index += 3;
            }

            return matches.sort((a, b) => a.index! - b.index!);
        }

        let foundCssDebuggingLoad = false;

        async function searchAndLoadLazyChunks(factoryCode: string) {
            // Workaround to avoid loading the CSS debugging chunk which turns the app pink
            // const hasCssDebuggingLoad = foundCssDebuggingLoad ? false : (foundCssDebuggingLoad = factoryCode.includes(".cssDebuggingEnabled&&"));

            const hasCssDebuggingLoad = foundCssDebuggingLoad = false;

            const lazyChunks = findLazyChunkMatches(factoryCode, hasCssDebuggingLoad);
            const validChunkGroups = new Set<[chunkIds: PropertyKey[], entryPoint: PropertyKey]>();

            for (const [, rawChunkIds, entryPoint] of lazyChunks) {
                const chunkIds = rawChunkIds ? Webpack.parseChunkIds(rawChunkIds) : [];

                if (chunkIds.length === 0) {
                    continue;
                }

                let invalidChunkGroup = false;

                for (const id of chunkIds) {
                    if (hasCssDebuggingLoad) {
                        if (chunkIds.length > 1) {
                            throw new Error("Found multiple chunks in factory that loads the CSS debugging chunk");
                        }

                        invalidChunks.add(id);
                        invalidChunkGroup = true;
                        break;
                    }

                    const chunkFileName = getChunkFileName(id);
                    if (chunkFileName == null || chunkFileName === "undefined.js") continue;

                    validChunks.add(id);
                }

                if (!invalidChunkGroup) {
                    const numEntryPoint = Number(entryPoint);
                    validChunkGroups.add([chunkIds, Number.isNaN(numEntryPoint) ? entryPoint : String(numEntryPoint)]);
                }
            }

            // Loads all found valid chunk groups
            await Promise.all(
                Array.from(validChunkGroups)
                    .map(([chunkIds]) =>
                        Promise.all(chunkIds.map(loadChunk))
                    )
            );

            for (const [, entryPoint] of validChunkGroups) {
                deferredRequires.add(entryPoint);
            }
        }

        function factoryListener(factory: AnyModuleFactory | ModuleFactory) {
            pendingSearches++;
            searchAndLoadLazyChunks(String(factory))
                .finally(() => {
                    if (--pendingSearches === 0) chunkSearchingDoneResolve();
                });
        }

        Webpack.factoryListeners.add(factoryListener);
        for (const moduleId in wreq.m) {
            factoryListener(wreq.m[moduleId]);
        }

        await chunkSearchingDone;
        Webpack.factoryListeners.delete(factoryListener);

        // All chunks Discord has mapped to asset files, even if they are not used anymore
        const chunksMap = getWebpackChunkMap();
        if (!chunksMap) throw new Error("Failed to get chunk map");

        const allChunks = Object.keys(chunksMap);
        if (allChunks.length === 0) throw new Error("Failed to get all chunks");

        // Chunks which our regex could not catch to load
        const chunksLeft = allChunks.filter(id => {
            return !(validChunks.has(id) || invalidChunks.has(id));
        });

        await Promise.all(chunksLeft.map(id => queue(async () => {
            const chunkCode = await fetch(wreq.p + getChunkFileName(id)).then(r => r.text());

            if (JSON_CHUNK_REGEX.test(chunkCode) || WORKER_ASSET_REGEX.test(chunkCode)) return;

            await loadChunk(id);
        })));

        for (const deferredRequire of deferredRequires) {
            try {
                if (wreq.m[deferredRequire]) wreq(deferredRequire);
            } catch (err) {
                if (err instanceof TypeError && err.message.includes("reading 'nativeModules'")) {
                    continue;
                }

                console.error(err);
            }
        }

        LazyChunkLoaderLogger.log("Finished loading all chunks!");
        chunksAlreadyLoaded = true;
    } catch (e) {
        LazyChunkLoaderLogger.log("A fatal error occurred:", e);
    }
}
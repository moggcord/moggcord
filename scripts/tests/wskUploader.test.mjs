/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";

const workspace = await mkdtemp(join(tmpdir(), "wsk-plugin-test-"));
const bundled = join(workspace, "native.mjs");
globalThis.wskOpenedFolders = [];
globalThis.wskOpenPathError = "";
globalThis.wskTrashedFiles = [];
globalThis.wskTrashError = "";
globalThis.wskTestWorkspace = await realpath(workspace);
await build({
    entryPoints: ["src/moggcordplugins/wskUploader.desktop/native.ts"],
    outfile: bundled,
    bundle: true,
    format: "esm",
    platform: "node",
    plugins: [{
        name: "test-electron",
        setup(builder) {
            builder.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "test" }));
            builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: `
                import { mkdir, rename } from 'node:fs/promises';
                import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
                export const app = { getPath() { throw new Error('Specify a test folder'); } };
                export const shell = {
                    async openPath(path) { globalThis.wskOpenedFolders.push(path); return globalThis.wskOpenPathError; },
                    async trashItem(path) {
                        const part = relative(globalThis.wskTestWorkspace, path);
                        if (!part || isAbsolute(part) || part === '..' || part.startsWith('..' + sep)) throw new Error('Only synthetic test files may be moved');
                        if (globalThis.wskTrashError) throw new Error(globalThis.wskTrashError);
                        const trash = join(dirname(path), '..', '..', '.test-trash');
                        await mkdir(trash, { recursive: true });
                        await rename(path, join(trash, basename(path)));
                        globalThis.wskTrashedFiles.push(path);
                    }
                };
            ` }));
        }
    }]
});
const native = await import(pathToFileURL(bundled).href);
const rendererFile = join(workspace, "renderer.mjs");
const rendererMocks = {
    "@api/Settings": "export const definePluginSettings = definitions => ({ def: definitions, store: globalThis.wskHarness.settings = Object.fromEntries(Object.entries(definitions).map(([key, value]) => [key, value.default])) });",
    "@components/Button": "export const Button = 'button'; export const TextButton = 'button';",
    "@components/ErrorBoundary": "export default { wrap: component => component };",
    "@utils/css": "export const classNameFactory = prefix => name => prefix + name;",
    "@utils/Logger": "export class Logger { warn() {} error() {} }",
    "@utils/types": "export default plugin => plugin; export const OptionType = { STRING: 1, NUMBER: 2, COMPONENT: 3, BOOLEAN: 4 };",
    "@vencord/discord-types/enums": "export const CloudUploadPlatform = { WEB: 0 };",
    "@webpack/common": "export const { ChannelStore, CloudUploader, Constants, PermissionsBits, PermissionStore, RestAPI, showToast, SnowflakeUtils, Toasts, useEffect, UserStore, useState } = globalThis.wskHarness.common;"
};
await build({
    entryPoints: ["src/moggcordplugins/wskUploader.desktop/index.tsx"],
    outfile: rendererFile,
    bundle: true,
    format: "esm",
    platform: "node",
    jsxFactory: "globalThis.wskHarness.element",
    jsxFragment: "globalThis.wskHarness.fragment",
    loader: { ".css": "empty" },
    plugins: [{
        name: "test-discord",
        setup(builder) {
            builder.onResolve({ filter: /^@/ }, args => ({ path: args.path, namespace: "mock-discord" }));
            builder.onLoad({ filter: /.*/, namespace: "mock-discord" }, args => {
                assert.ok(rendererMocks[args.path], `Unexpected renderer import: ${args.path}`);
                return { contents: rendererMocks[args.path] };
            });
        }
    }]
});
const caller = { sender: { id: 1, isDestroyed: () => false } };
const other = { sender: { id: 2, isDestroyed: () => false } };
const account = "10000000000000001";
const channel = "10000000000000002";
const guild = "10000000000000003";
const nonce = "10000000000000004";
const message = "10000000000000005";
const maxBytes = 1024 * 1024;

async function fixture(files = { "first.jpg": "synthetic image data" }) {
    const root = await mkdtemp(join(workspace, "fixture-"));
    await mkdir(join(root, "VIP", "Photos"), { recursive: true });
    await writeFile(join(root, "config.json"), JSON.stringify({
        token: "DO_NOT_EXPOSE_THIS_SECRET",
        channels: { VIP: { Photos: channel } },
        guilds: { VIP: guild },
        randomCaptions: ["test caption"]
    }));
    for (const [name, data] of Object.entries(files)) {
        const path = join(root, "VIP", "Photos", name);
        await writeFile(path, data);
        const settled = new Date(Date.now() - 10_000);
        await utimes(path, settled, settled);
    }
    return root;
}

let rendererImport = 0;
async function rendererFixture(mode = "success", options = {}) {
    const root = options.root ?? await fixture(options.files);
    const posts = [];
    const postTimes = [];
    const uploadTimes = [];
    let mounted = false;
    let cleanup;
    let inspections = 0;
    let plugin;
    const harness = {
        account,
        fragment: "fragment",
        element: (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } }),
        common: {
            ChannelStore: { getChannel: () => mode === "missing-channel" ? undefined : ({ id: channel, guild_id: mode === "wrong-guild" ? "10000000000000008" : guild, name: mode === "hidden-channel" ? "___hidden___" : "Test media" }) },
            CloudUploader: class extends EventEmitter {
                constructor(item) {
                    super();
                    this.filename = item.file.name;
                    this.uploadedFilename = "mock-attachment-path";
                }
                upload() {
                    uploadTimes.push(Date.now());
                    queueMicrotask(() => {
                        if (mode === "rate-limit-upload" && uploadTimes.length === 1) {
                            this.error = { status: 429, body: { retry_after: 0.02 } };
                            this.emit("error");
                            return;
                        }
                        if (mode === "account-switch") harness.account = "10000000000000009";
                        if (mode === "cancel-upload") plugin.stop();
                        this.emit("complete");
                    });
                }
                cancel() {}
            },
            Constants: { Endpoints: { MESSAGES: id => `/channels/${id}/messages` } },
            PermissionsBits: { VIEW_CHANNEL: 1n, SEND_MESSAGES: 2n, ATTACH_FILES: 4n },
            PermissionStore: { can: () => mode !== "no-permission" },
            RestAPI: {
                post: async request => {
                    posts.push(request);
                    postTimes.push(Date.now());
                    if (mode === "post-reject") throw { status: 503, body: { message: "Mock unavailable" } };
                    if (mode === "rate-limit-exhausted" || (["rate-limit-post", "rate-limit-header", "rate-limit-stop", "rate-limit-switch", "rate-limit-fallback", "rate-limit-restart"].includes(mode) && posts.length === 1)) {
                        if (["rate-limit-stop", "rate-limit-fallback", "rate-limit-restart"].includes(mode)) setTimeout(() => plugin.stop(), 20);
                        if (mode === "rate-limit-switch") setTimeout(() => { harness.account = "10000000000000009"; }, 20);
                        if (mode === "rate-limit-header") throw { status: 429, headers: { "Retry-After": "0.02" } };
                        if (mode === "rate-limit-fallback") throw { status: 429 };
                        throw { status: 429, body: { retry_after: mode === "rate-limit-stop" ? 60 : 0.02, global: true }, headers: { "Retry-After": "0.03", "X-RateLimit-Reset-After": "0.04" } };
                    }
                    if (mode === "bucket-reset" && posts.length === 1) return { body: { id: message }, headers: { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset-After": "6" } };
                    if (!["completed", "limit-paused"].includes(mode)) plugin.stop();
                    return { body: { id: message } };
                }
            },
            showToast: () => undefined,
            SnowflakeUtils: { fromTimestamp: () => nonce },
            Toasts: { Type: { FAILURE: 1 } },
            useEffect: effect => {
                if (!mounted) {
                    mounted = true;
                    cleanup = effect();
                }
            },
            UserStore: { getCurrentUser: () => ({ id: harness.account }) },
            useState: value => [value, () => undefined]
        }
    };
    globalThis.wskHarness = harness;
    globalThis.VencordNative = { pluginHelpers: { WSKUploader: Object.fromEntries(Object.entries(native).map(([name, fn]) => [name, (...args) => {
        if (name === "inspect") inspections++;
        return fn(caller, ...args);
    }])) } };
    plugin = (await import(`${pathToFileURL(rendererFile).href}?test=${rendererImport++}`)).default;
    harness.settings.folder = root;
    harness.settings.trashAfterSend = options.trashAfterSend ?? false;
    harness.settings.deleteVideosAfterSend = options.deleteVideosAfterSend ?? true;
    assert.equal(harness.settings.dailyLimitsEnabled, false, "Daily limits must be opt-in by default");
    harness.settings.dailyLimitsEnabled = options.dailyLimitsEnabled ?? true;
    if (options.dailyLimit !== undefined) harness.settings.dailyLimit = options.dailyLimit;
    if (mode === "bucket-reset") harness.settings.sendIntervalSeconds = 5;
    function nodes(tree) {
        if (!tree || typeof tree !== "object") return [];
        return [tree, ...(tree.props?.children ?? []).flatMap(nodes)];
    }
    function panel() {
        assert.equal(plugin.settingsAboutComponent, undefined, "The large control panel must not be placed in the fixed modal header");
        assert.equal(plugin.settings.def.controlPanel.type, 3, "The control panel must be a scrollable component setting");
        const element = plugin.settings.def.controlPanel.component();
        return nodes(element.type(element.props));
    }
    const start = panel().find(node => node.type === "button" && node.props.children[0] === "Start");
    assert.ok(start);
    const inspectOnly = ["inspect-only", "missing-channel", "wrong-guild", "hidden-channel"].includes(mode);
    if (!inspectOnly) start.props.onClick();
    const timeout = Date.now() + (mode === "bucket-reset" ? 10_000 : 3000);
    while (inspectOnly && !panel().some(node => node.type === "table") && Date.now() < timeout) await new Promise(resolve => setTimeout(resolve, 5));
    if (inspectOnly) assert.ok(panel().some(node => node.type === "table"), "Opening settings must load the overview without a button");
    if (["completed", "limit-paused"].includes(mode)) {
        const reachedStatus = () => mode === "completed" ? panel().some(node => node.type === "section" && node.props["data-completed"]) : panel().some(node => node.props.role === "status" && node.props.children[0].includes("Watching folders."));
        while (!reachedStatus() && Date.now() < timeout) await new Promise(resolve => setTimeout(resolve, 5));
        assert.ok(reachedStatus(), "The running worker should reach the expected status");
        return { root, posts, panel: panel(), readPanel: panel, cleanup, stop: plugin.stop };
    }
    while (panel().find(node => node.type === "button" && node.props.children[0] === "Start").props.disabled && Date.now() < timeout) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(panel().find(node => node.type === "button" && node.props.children[0] === "Start").props.disabled, false, "The worker should settle and release its lock");
    if (!options.keepMounted) cleanup();
    return { root, posts, postTimes, uploadTimes, panel: panel(), readPanel: panel, start: start.props.onClick, cleanup, inspectionCount: () => inspections };
}

test("The compact overview refreshes added and removed files without starting uploads and stops polling on close", async () => {
    const { root, posts, readPanel, cleanup, inspectionCount } = await rendererFixture("inspect-only", { keepMounted: true });
    const count = () => readPanel().find(node => node.props.className === "mc-wsk-stats")?.props.children[0].props.children[0].props.children[0];
    const waitForCount = async expected => {
        const deadline = Date.now() + 5000;
        while (count() !== expected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(count(), expected);
    };
    try {
        assert.equal(count(), 1);
        assert.equal(readPanel().some(node => node.type === "button" && node.props.children[0] === "Ordner prüfen"), false);
        assert.equal(readPanel().find(node => node.type === "section").props.children[0].props.className, "mc-wsk-toolbar");
        assert.deepEqual(readPanel().filter(node => node.type === "th").map(node => node.props.children[0]), ["Category", "Destination", "Today / Limit", "Local files"]);
        assert.ok(readPanel().some(node => node.type === "details" && !node.props.open));
        await writeFile(join(root, "VIP", "Photos", "new.mp4"), "synthetic video");
        await waitForCount(2);
        await rm(join(root, "VIP", "Photos", "new.mp4"));
        await waitForCount(1);
        assert.equal(posts.length, 0);
        await assert.rejects(readFile(join(root, ".wsk-plugin-state.json")), { code: "ENOENT" });
        cleanup();
        const closedCount = inspectionCount();
        await new Promise(resolve => setTimeout(resolve, 2100));
        assert.equal(inspectionCount(), closedCount);
    } finally {
        cleanup();
    }
});

test("Daily limits are off until the button is clicked, editable before Start and persist separately for each category", async () => {
    const root = await fixture();
    await mkdir(join(root, "VIP", "Other"));
    await writeFile(join(root, "config.json"), JSON.stringify({ channels: { VIP: { Photos: channel, Other: "10000000000000007" } }, guilds: { VIP: guild } }));
    const { readPanel, posts } = await rendererFixture("inspect-only", { root, dailyLimitsEnabled: false });
    const button = () => readPanel().find(node => node.type === "button" && node.props.children[0] === "Daily limits: ");
    assert.equal(button().props["aria-pressed"], false);
    assert.equal(readPanel().some(node => node.type === "input"), false);
    assert.ok(readPanel().some(node => node.type === "th" && node.props.children[0] === "Sent today"));
    button().props.onClick();
    const enabledDeadline = Date.now() + 1000;
    while (!button().props["aria-pressed"] && Date.now() < enabledDeadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(button().props["aria-pressed"], true);
    for (const [routeId, value] of [["VIP/Photos", "7"], ["VIP/Other", "12"]]) {
        const input = readPanel().find(node => node.type === "input" && node.props["aria-label"] === `Daily limit for ${routeId}`);
        assert.equal(input.props.disabled, false);
        input.props.onBlur({ currentTarget: { value } });
        const deadline = Date.now() + 1000;
        while (readPanel().find(node => node.type === "button" && node.props.children[0] === "Start").props.disabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    }
    const saved = JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8"));
    assert.deepEqual(saved.limits, { "VIP/Photos": 7, "VIP/Other": 12 });
    assert.deepEqual(saved.deliveries, {});
    button().props.onClick();
    const disabledDeadline = Date.now() + 1000;
    while (button().props["aria-pressed"] && Date.now() < disabledDeadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(button().props["aria-pressed"], false);
    assert.equal(readPanel().some(node => node.type === "input"), false);
    assert.equal(posts.length, 0);
    const snapshot = await native.inspect(caller, root, 5, maxBytes, false);
    assert.equal(snapshot.routes.find(route => route.route.id === "VIP/Photos").limit, 7);
    assert.equal(snapshot.routes.find(route => route.route.id === "VIP/Other").limit, 12);
});

test("Disabled daily limits bypass saved caps; enabling them checks before the next reservation", async () => {
    const root = await fixture({ "first.jpg": "one", "second.jpg": "two" });
    await native.setLimit(caller, root, "VIP/Photos", 0);
    let snapshot = await native.begin(caller, root, account, 5, maxBytes, false, false, false);
    assert.equal(snapshot.limitsEnabled, false);
    let job = snapshot.routes[0].next;
    assert.ok(job);
    await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
    await native.settle(caller, snapshot.configuration.root, job.key, message);
    snapshot = await native.refresh(caller, snapshot.configuration.root);
    job = snapshot.routes[0].next;
    assert.ok(job, "A saved cap must not stop sending when limits are disabled");
    assert.throws(() => native.setLimitsEnabled(other, snapshot.configuration.root, true), /another window/);
    native.setLimitsEnabled(caller, snapshot.configuration.root, true);
    await assert.rejects(native.prepare(caller, snapshot.configuration.root, job.key, nonce), /daily limit/);
    const limited = await native.inspect(caller, root, 5, maxBytes, false);
    assert.equal(limited.limitsEnabled, true, "The active session determines the actual limit mode");
    assert.equal(limited.routes[0].next, undefined);
    await native.setLimit(caller, root, "VIP/Photos", 2);
    snapshot = await native.refresh(caller, snapshot.configuration.root);
    assert.ok(snapshot.routes[0].next);
    await native.end(caller, snapshot.configuration.root);
});

test("Idle daily-limit saves validate categories and cannot edit another window's session", async () => {
    const root = await fixture();
    await assert.rejects(native.setLimit(caller, root, "../Elsewhere", 2), /category/);
    await assert.rejects(native.setLimit(caller, root, "VIP/Photos", -1), /daily limit/);
    await native.setLimit(caller, root, "VIP/Photos", 3);
    const snapshot = await native.begin(caller, root, account, 5, maxBytes);
    assert.equal(snapshot.routes[0].limit, 3);
    await assert.rejects(native.setLimit(other, root, "VIP/Photos", 10), /another window/);
    assert.equal((await native.refresh(caller, snapshot.configuration.root)).routes[0].limit, 3);
    await native.end(caller, snapshot.configuration.root);
});

test("The final confirmed upload turns the dashboard green; new files remove the completed state", async () => {
    const { root, panel, readPanel, posts, cleanup, stop } = await rendererFixture("completed", { files: { "clip.mp4": "video" }, keepMounted: true, dailyLimitsEnabled: false });
    try {
        assert.equal(posts.length, 1);
        assert.ok(panel.some(node => node.type === "section" && node.props["data-completed"]));
        assert.ok(panel.some(node => node.type === "span" && node.props.className === "mc-wsk-complete-check"));
        assert.ok(panel.some(node => node.type === "li" && node.props["data-level"] === "success" && node.props.children[1].props.children[0] === "All uploads completed. Watching for new files."));
        await assert.rejects(readFile(join(root, "VIP", "Photos", "clip.mp4")), { code: "ENOENT" });
        await writeFile(join(root, "VIP", "Photos", "next.mp4"), "next video");
        const deadline = Date.now() + 5000;
        while (readPanel().find(node => node.type === "section").props["data-completed"] && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(readPanel().find(node => node.type === "section").props["data-completed"], false);
    } finally {
        stop();
        cleanup();
        const deadline = Date.now() + 1000;
        while (readPanel().find(node => node.type === "button" && node.props.children[0] === "Start").props.disabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    }
});

test("A queue paused by a daily limit does not claim to be completed", async () => {
    const { readPanel, posts, cleanup, stop } = await rendererFixture("limit-paused", { dailyLimit: 0 });
    try {
        assert.equal(posts.length, 0);
        assert.equal(readPanel().find(node => node.type === "section").props["data-completed"], false);
    } finally {
        stop();
        cleanup();
        const deadline = Date.now() + 1000;
        while (readPanel().find(node => node.type === "button" && node.props.children[0] === "Start").props.disabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    }
});

test("Failed or stopped uploads never show the green completed status", async () => {
    for (const mode of ["post-reject", "cancel-upload", "rate-limit-exhausted"]) {
        const { panel } = await rendererFixture(mode);
        assert.equal(panel.find(node => node.type === "section").props["data-completed"], false);
        assert.equal(panel.some(node => node.type === "li" && node.props.children[1].props.children[0] === "All uploads completed. Watching for new files."), false);
    }
});

test("Inspection strips the token, finds media and does not write a ledger", async () => {
    const root = await fixture();
    const snapshot = await native.inspect(caller, root, 5, maxBytes);
    assert.equal(snapshot.routes[0].queued, 1);
    assert.equal(snapshot.routes[0].fileCount, 1);
    assert.equal(snapshot.routes[0].folder, join(await realpath(root), "VIP", "Photos"));
    assert.equal(snapshot.routes[0].next.filename, "first.jpg");
    assert.ok(!JSON.stringify(snapshot).includes("DO_NOT_EXPOSE_THIS_SECRET"));
    await assert.rejects(readFile(join(root, ".wsk-plugin-state.json")), { code: "ENOENT" });
});

test("Identical content is queued once per target channel", async () => {
    const root = await fixture({ "first.jpg": "same", "second.jpg": "same" });
    const snapshot = await native.inspect(caller, root, 5, maxBytes);
    assert.equal(snapshot.routes[0].queued, 1);
    assert.equal(snapshot.routes[0].fileCount, 2);
});

test("File totals include unsupported, empty and oversized files but not subfolders", async () => {
    const root = await fixture({ "empty.jpg": "", "large.mp4": "123456", "notes.txt": "not media" });
    await mkdir(join(root, "VIP", "Photos", "Subfolder"));
    const snapshot = await native.inspect(caller, root, 5, 1);
    assert.equal(snapshot.routes[0].fileCount, 3);
    assert.equal(snapshot.routes[0].queued, 0);
});

test("Missing category folders have a zero total and retain their full display path", async () => {
    const root = await fixture();
    await writeFile(join(root, "config.json"), JSON.stringify({ channels: { VIP: { Missing: channel } }, guilds: { VIP: guild } }));
    const snapshot = await native.inspect(caller, root, 5, maxBytes);
    assert.equal(snapshot.routes[0].fileCount, 0);
    assert.equal(snapshot.routes[0].folder, join(await realpath(root), "VIP", "Missing"));
});

test("Folder links open only configured category directories and report Explorer failures", async () => {
    const root = await fixture();
    const before = globalThis.wskOpenedFolders.length;
    await native.openFolder(caller, root, "VIP/Photos");
    assert.equal(globalThis.wskOpenedFolders[before], await realpath(join(root, "VIP", "Photos")));
    await assert.rejects(native.openFolder(caller, root, "../Elsewhere"), /not found/);
    assert.equal(globalThis.wskOpenedFolders.length, before + 1);
    globalThis.wskOpenPathError = "Synthetic Explorer failure";
    try {
        await assert.rejects(native.openFolder(caller, root, "VIP/Photos"), /Synthetic Explorer failure/);
    } finally {
        globalThis.wskOpenPathError = "";
    }
});

test("A second window cannot run the same queue", async () => {
    const root = await fixture();
    await native.begin(caller, root, account, 5, maxBytes);
    await assert.rejects(native.begin(other, root, account, 5, maxBytes), /already/);
    const resolved = await realpath(root);
    assert.throws(() => native.refresh(other, resolved), /another window/);
    await native.end(caller, await realpath(root));
});

test("Concurrent starts have exactly one owner", async () => {
    const root = await fixture();
    const outcomes = await Promise.allSettled([native.begin(caller, root, account, 5, maxBytes), native.begin(other, root, account, 5, maxBytes)]);
    assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
    await native.end(outcomes[0].status === "fulfilled" ? caller : other, await realpath(root));
});

test("Confirmed delivery is persisted, respects the daily limit and keeps originals", async () => {
    const root = await fixture({ "first.jpg": "first", "second.mp4": "second" });
    let snapshot = await native.begin(caller, root, account, 1, maxBytes);
    const job = snapshot.routes[0].next;
    const result = await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
    assert.equal(new TextDecoder().decode(result.data), "first");
    await native.settle(caller, snapshot.configuration.root, job.key, message);
    snapshot = await native.refresh(caller, snapshot.configuration.root);
    assert.equal(snapshot.sentTotal, 1);
    assert.equal(snapshot.routes[0].sentToday, 1);
    assert.equal(snapshot.routes[0].fileCount, 2);
    assert.equal(snapshot.routes[0].queued, 1);
    assert.equal(snapshot.routes[0].next, undefined);
    assert.equal(await readFile(join(root, "VIP", "Photos", "first.jpg"), "utf8"), "first");
    await native.end(caller, snapshot.configuration.root);
    snapshot = await native.begin(caller, root, account, 5, maxBytes);
    assert.equal(snapshot.sentTotal, 1);
    assert.equal(snapshot.routes[0].queued, 1);
    await native.end(caller, snapshot.configuration.root);
});

test("An uncertain delivery survives restart and is not automatically retried", async () => {
    const root = await fixture();
    let snapshot = await native.begin(caller, root, account, 5, maxBytes);
    const job = snapshot.routes[0].next;
    await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
    await native.end(caller, snapshot.configuration.root);
    snapshot = await native.begin(caller, root, account, 5, maxBytes);
    assert.equal(snapshot.routes[0].held, 1);
    assert.equal(snapshot.routes[0].queued, 0);
    assert.equal(snapshot.routes[0].next, undefined);
    await native.end(caller, snapshot.configuration.root);
});

test("Cancellation before sending releases a reservation", async () => {
    const root = await fixture();
    let snapshot = await native.begin(caller, root, account, 5, maxBytes);
    const job = snapshot.routes[0].next;
    await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
    await native.settle(caller, snapshot.configuration.root, job.key, undefined, true);
    snapshot = await native.refresh(caller, snapshot.configuration.root);
    assert.equal(snapshot.routes[0].queued, 1);
    assert.equal(snapshot.routes[0].held, 0);
    await native.end(caller, snapshot.configuration.root);
});

test("Per-category limit edits are persisted and checked before reservation", async () => {
    const root = await fixture();
    let snapshot = await native.begin(caller, root, account, 5, maxBytes);
    const job = snapshot.routes[0].next;
    await native.setLimit(caller, snapshot.configuration.root, job.route.id, 0);
    await assert.rejects(native.prepare(caller, snapshot.configuration.root, job.key, nonce), /daily limit/);
    await native.end(caller, snapshot.configuration.root);
    snapshot = await native.begin(caller, root, account, 5, maxBytes);
    assert.equal(snapshot.routes[0].limit, 0);
    assert.equal(snapshot.routes[0].next, undefined);
    await native.end(caller, snapshot.configuration.root);
});

test("Yesterday's deliveries do not exhaust today's limit", async () => {
    const root = await fixture({ "first.jpg": "first", "second.mp4": "second" });
    let snapshot = await native.begin(caller, root, account, 1, maxBytes);
    const job = snapshot.routes[0].next;
    await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
    await native.settle(caller, snapshot.configuration.root, job.key, message);
    await native.end(caller, snapshot.configuration.root);
    const path = join(root, ".wsk-plugin-state.json");
    const ledger = JSON.parse(await readFile(path, "utf8"));
    ledger.deliveries[job.key].day = "2000-1-1";
    await writeFile(path, JSON.stringify(ledger));
    snapshot = await native.begin(caller, root, account, 1, maxBytes);
    assert.equal(snapshot.routes[0].sentToday, 0);
    assert.equal(snapshot.routes[0].next.filename, "second.mp4");
    await native.end(caller, snapshot.configuration.root);
});

test("Changed files cannot be sent from a stale scan", async () => {
    const root = await fixture();
    const snapshot = await native.begin(caller, root, account, 5, maxBytes);
    const job = snapshot.routes[0].next;
    await writeFile(join(root, "VIP", "Photos", job.filename), "new content");
    await assert.rejects(native.prepare(caller, snapshot.configuration.root, job.key, nonce), /changed/);
    await native.end(caller, snapshot.configuration.root);
});

test("Oversized, empty, unsupported and unsettled files are not uploaded", async () => {
    const root = await fixture({ "empty.jpg": "", "large.mp4": "123456", "secret.txt": "not media" });
    const path = join(root, "VIP", "Photos", "new.jpg");
    await writeFile(path, "new");
    const snapshot = await native.inspect(caller, root, 5, 5);
    assert.equal(snapshot.routes[0].queued, 0);
    assert.equal(snapshot.routes[0].skipped, 3);
});

test("Corrupt ledger is not discarded or overwritten", async () => {
    const root = await fixture();
    const path = join(root, ".wsk-plugin-state.json");
    await writeFile(path, "broken");
    await assert.rejects(native.begin(caller, root, account, 5, maxBytes), /not be overwritten/);
    assert.equal(await readFile(path, "utf8"), "broken");
});

test("Path traversal in folder configuration is rejected", async () => {
    const root = await fixture();
    await writeFile(join(root, "config.json"), JSON.stringify({ channels: { "..": { Photos: channel } }, guilds: { "..": guild } }));
    await assert.rejects(native.inspect(caller, root, 5, maxBytes), /invalid/);
});

test("A category junction outside the configured root is rejected", async () => {
    const root = await fixture();
    const outside = await mkdtemp(join(workspace, "outside-"));
    await symlink(outside, join(root, "VIP", "Elsewhere"), "junction");
    await writeFile(join(root, "config.json"), JSON.stringify({ channels: { VIP: { Elsewhere: channel } }, guilds: { VIP: guild } }));
    await assert.rejects(native.inspect(caller, root, 5, maxBytes), /outside/);
    const before = globalThis.wskOpenedFolders.length;
    await assert.rejects(native.openFolder(caller, root, "VIP/Elsewhere"), /outside/);
    assert.equal(globalThis.wskOpenedFolders.length, before);
});

test("The renderer automatically uploads and sends after Start, without a per-file confirmation", async () => {
    const { root, posts, panel } = await rendererFixture();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, `/channels/${channel}/messages`);
    assert.equal(posts[0].body.content, "!Hecho");
    assert.equal(posts[0].body.attachments.length, 1);
    assert.equal(posts[0].body.enforce_nonce, true);
    assert.deepEqual(posts[0].body.allowed_mentions, { parse: [] });
    const ledger = JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8"));
    assert.equal(Object.values(ledger.deliveries)[0].status, "sent");
    assert.deepEqual(panel.filter(node => node.type === "th").map(node => node.props.children[0]), ["Category", "Destination", "Today / Limit", "Local files"]);
    assert.ok(panel.some(node => node.type === "strong" && node.props.children[0] === 1));
    assert.ok(panel.some(node => node.type === "li" && node.props.children[1].props.children[0].includes("Uploading first.jpg")));
    assert.ok(panel.some(node => node.type === "li" && node.props.children[1].props.children[0].includes("Delivered first.jpg")));
    const folderLink = panel.find(node => node.type === "button" && node.props.className === "mc-wsk-folder-link");
    assert.equal(folderLink.props.children[0], "VIP/Photos");
    assert.equal(folderLink.props.title, `${join(await realpath(root), "VIP", "Photos")}\nOpen in Explorer`);
    assert.ok(panel.some(node => node.type === "td" && node.props.children[0] === "#Test media"));
    const opened = globalThis.wskOpenedFolders.length;
    folderLink.props.onClick();
    const deadline = Date.now() + 1000;
    while (globalThis.wskOpenedFolders.length === opened && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(globalThis.wskOpenedFolders[opened], await realpath(join(root, "VIP", "Photos")));
});

test("Missing, hidden or unrelated target channels show an honest fallback with their ID", async () => {
    for (const mode of ["missing-channel", "wrong-guild", "hidden-channel"]) {
        const { posts, panel } = await rendererFixture(mode);
        assert.equal(posts.length, 0);
        assert.ok(panel.some(node => node.type === "td" && node.props.children[0] === `Unavailable (ID: ${channel})`));
        assert.ok(!panel.some(node => node.type === "td" && node.props.children[0] === "___hidden___"));
    }
});

test("An account change during uploading prevents the message from being sent", async () => {
    const { root, posts } = await rendererFixture("account-switch");
    assert.equal(posts.length, 0);
    const ledger = JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8"));
    assert.equal(Object.keys(ledger.deliveries).length, 0);
});

test("Stop cancels the upload and releases the unsent reservation", async () => {
    const { root, posts } = await rendererFixture("cancel-upload");
    assert.equal(posts.length, 0);
    const ledger = JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8"));
    assert.equal(Object.keys(ledger.deliveries).length, 0);
});

test("A failed message POST stops the worker and holds the uncertain delivery", async () => {
    const { root, posts } = await rendererFixture("post-reject");
    assert.equal(posts.length, 1);
    const ledger = JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8"));
    assert.equal(Object.values(ledger.deliveries)[0].status, "sending");
});

test("Missing attachment permissions stop before preparing or sending", async () => {
    const { root, posts } = await rendererFixture("no-permission");
    assert.equal(posts.length, 0);
    await assert.rejects(readFile(join(root, ".wsk-plugin-state.json")), { code: "ENOENT" });
});

test("The recycle option requires a confirmed, persisted send and only moves the uploaded file", async () => {
    const root = await fixture({ "first.jpg": "one", "second.jpg": "two" });
    let snapshot = await native.begin(caller, root, account, 5, maxBytes, true);
    const job = snapshot.routes[0].next;
    await assert.rejects(native.trashSent(caller, snapshot.configuration.root, job.key), /confirmed/);
    await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
    await native.settle(caller, snapshot.configuration.root, job.key);
    await assert.rejects(native.trashSent(caller, snapshot.configuration.root, job.key), /confirmed/);
    await native.settle(caller, snapshot.configuration.root, job.key, message);
    await assert.rejects(native.trashSent(other, snapshot.configuration.root, job.key), /another window/);
    await native.trashSent(caller, snapshot.configuration.root, job.key);
    await assert.rejects(readFile(join(root, "VIP", "Photos", job.filename)), { code: "ENOENT" });
    assert.equal(await readFile(join(root, ".test-trash", job.filename), "utf8"), "one");
    assert.equal(await readFile(join(root, "VIP", "Photos", "second.jpg"), "utf8"), "two");
    snapshot = await native.refresh(caller, snapshot.configuration.root);
    assert.equal(snapshot.sentTotal, 1);
    assert.equal(snapshot.routes[0].fileCount, 1);
    await native.end(caller, snapshot.configuration.root);
});

test("The recycle option is disabled by default even after a confirmed send", async () => {
    const root = await fixture();
    const snapshot = await native.begin(caller, root, account, 5, maxBytes);
    const job = snapshot.routes[0].next;
    await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
    await native.settle(caller, snapshot.configuration.root, job.key, message);
    await assert.rejects(native.trashSent(caller, snapshot.configuration.root, job.key), /Recycle Bin option/);
    assert.equal(await readFile(join(root, "VIP", "Photos", job.filename), "utf8"), "synthetic image data");
    await native.end(caller, snapshot.configuration.root);
});

test("Changed originals and unpersisted send confirmations are never recycled", async () => {
    const root = await fixture({ "first.jpg": "one" });
    const snapshot = await native.begin(caller, root, account, 5, maxBytes, true);
    const job = snapshot.routes[0].next;
    await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
    await native.settle(caller, snapshot.configuration.root, job.key, message);
    const ledgerPath = join(root, ".wsk-plugin-state.json");
    const saved = await readFile(ledgerPath, "utf8");
    const ledger = JSON.parse(saved);
    ledger.deliveries[job.key].status = "sending";
    await writeFile(ledgerPath, JSON.stringify(ledger));
    await assert.rejects(native.trashSent(caller, snapshot.configuration.root, job.key), /safely saved/);
    await writeFile(ledgerPath, saved);
    await writeFile(join(root, "VIP", "Photos", job.filename), "two");
    await assert.rejects(native.trashSent(caller, snapshot.configuration.root, job.key), /changed/);
    assert.equal(await readFile(join(root, "VIP", "Photos", job.filename), "utf8"), "two");
    await native.end(caller, snapshot.configuration.root);
});

test("Confirmed videos are permanently deleted only with permission and a persisted confirmation", async () => {
    const root = await fixture({ "first.mp4": "synthetic video", "photo.jpg": "synthetic photo" });
    let snapshot = await native.begin(caller, root, account, 5, maxBytes, false, true);
    const job = snapshot.routes[0].next;
    await assert.rejects(native.deleteSentVideo(caller, snapshot.configuration.root, job.key), /confirmed videos/);
    await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
    await native.settle(caller, snapshot.configuration.root, job.key, message);
    await assert.rejects(native.deleteSentVideo(other, snapshot.configuration.root, job.key), /another window/);
    const savedPath = join(root, ".wsk-plugin-state.json");
    const saved = await readFile(savedPath, "utf8");
    const altered = JSON.parse(saved);
    altered.deliveries[job.key].status = "sending";
    await writeFile(savedPath, JSON.stringify(altered));
    await assert.rejects(native.deleteSentVideo(caller, snapshot.configuration.root, job.key), /safely saved/);
    await writeFile(savedPath, saved);
    await native.deleteSentVideo(caller, snapshot.configuration.root, job.key);
    await assert.rejects(readFile(join(root, "VIP", "Photos", "first.mp4")), { code: "ENOENT" });
    await assert.rejects(readFile(join(root, ".test-trash", "first.mp4")), { code: "ENOENT" });
    snapshot = await native.refresh(caller, snapshot.configuration.root);
    const photo = snapshot.routes[0].next;
    await native.prepare(caller, snapshot.configuration.root, photo.key, nonce);
    await native.settle(caller, snapshot.configuration.root, photo.key, message);
    await assert.rejects(native.deleteSentVideo(caller, snapshot.configuration.root, photo.key), /confirmed videos/);
    assert.equal(await readFile(join(root, "VIP", "Photos", "photo.jpg"), "utf8"), "synthetic photo");
    await native.end(caller, snapshot.configuration.root);
});

test("Previously confirmed videos are cleaned on restart while changed, held, unsent files and images are kept", async () => {
    const root = await fixture({ "a-sent.mp4": "sent", "b-changed.mp4": "old", "c-held.mp4": "held", "d-unsent.mp4": "unsent", "photo.jpg": "photo" });
    let snapshot = await native.begin(caller, root, account, 5, maxBytes);
    for (const filename of ["a-sent.mp4", "b-changed.mp4", "c-held.mp4"]) {
        const job = snapshot.routes[0].next;
        assert.equal(job.filename, filename);
        await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
        await native.settle(caller, snapshot.configuration.root, job.key, filename === "c-held.mp4" ? undefined : message);
        snapshot = await native.refresh(caller, snapshot.configuration.root);
    }
    await assert.rejects(native.cleanupSentVideos(caller, snapshot.configuration.root), /disabled/);
    await native.end(caller, snapshot.configuration.root);
    const changed = join(root, "VIP", "Photos", "b-changed.mp4");
    await writeFile(changed, "new");
    await utimes(changed, new Date(Date.now() - 10_000), new Date(Date.now() - 10_000));
    snapshot = await native.begin(caller, root, account, 5, maxBytes, false, true);
    const cleanup = await native.cleanupSentVideos(caller, snapshot.configuration.root);
    assert.deepEqual(cleanup.deleted, [{ filename: "a-sent.mp4", routeId: "VIP/Photos" }]);
    assert.deepEqual(cleanup.failures, []);
    await assert.rejects(readFile(join(root, "VIP", "Photos", "a-sent.mp4")), { code: "ENOENT" });
    for (const filename of ["b-changed.mp4", "c-held.mp4", "d-unsent.mp4", "photo.jpg"]) assert.ok(await readFile(join(root, "VIP", "Photos", filename)));
    assert.equal(Object.values(JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8")).deliveries).filter(delivery => delivery.status === "sent").length, 2);
    await native.end(caller, snapshot.configuration.root);
});

test("The renderer permanently deletes a delivered video and logs its filename without using the Recycle Bin", async () => {
    const recycled = globalThis.wskTrashedFiles.length;
    const { root, posts, panel } = await rendererFixture("success", { files: { "clip.mp4": "video" }, trashAfterSend: true });
    assert.equal(posts.length, 1);
    assert.equal(globalThis.wskTrashedFiles.length, recycled);
    await assert.rejects(readFile(join(root, "VIP", "Photos", "clip.mp4")), { code: "ENOENT" });
    assert.ok(panel.some(node => node.type === "li" && node.props.children[1].props.children[0].includes("Permanently deleted: VIP/Photos/clip.mp4")));
});

test("Unconfirmed videos and videos with permanent deletion disabled remain local", async () => {
    for (const [mode, deleteVideosAfterSend] of [["post-reject", true], ["success", false]]) {
        const { root } = await rendererFixture(mode, { files: { "clip.mp4": "video" }, deleteVideosAfterSend });
        assert.equal(await readFile(join(root, "VIP", "Photos", "clip.mp4"), "utf8"), "video");
    }
});

test("Start cleans an old confirmed video before uploading the next file and logs both actions", async () => {
    const root = await fixture({ "old.mp4": "old video" });
    const snapshot = await native.begin(caller, root, account, 5, maxBytes);
    const job = snapshot.routes[0].next;
    await native.prepare(caller, snapshot.configuration.root, job.key, nonce);
    await native.settle(caller, snapshot.configuration.root, job.key, message);
    await native.end(caller, snapshot.configuration.root);
    const next = join(root, "VIP", "Photos", "new.mp4");
    await writeFile(next, "new video");
    await utimes(next, new Date(Date.now() - 10_000), new Date(Date.now() - 10_000));
    const { posts, panel } = await rendererFixture("success", { root });
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.attachments[0].filename, "new.mp4");
    for (const filename of ["old.mp4", "new.mp4"]) await assert.rejects(readFile(join(root, "VIP", "Photos", filename)), { code: "ENOENT" });
    assert.ok(panel.some(node => node.type === "li" && node.props.children[1].props.children[0].includes("previously sent video: VIP/Photos/old.mp4")));
});

test("The renderer recycles only after a successful send when the option is enabled", async () => {
    const before = globalThis.wskTrashedFiles.length;
    const { root, posts } = await rendererFixture("success", { trashAfterSend: true });
    assert.equal(posts.length, 1);
    assert.equal(globalThis.wskTrashedFiles.length, before + 1);
    await assert.rejects(readFile(join(root, "VIP", "Photos", "first.jpg")), { code: "ENOENT" });
    const ledger = JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8"));
    assert.equal(Object.values(ledger.deliveries)[0].status, "sent");
});

test("A recycle failure preserves the sent record and original without another upload", async () => {
    globalThis.wskTrashError = "Synthetic recycle failure";
    try {
        const { root, posts, panel } = await rendererFixture("success", { trashAfterSend: true });
        assert.equal(posts.length, 1);
        assert.ok(panel.some(node => node.props.role === "alert" && node.props.children[0].includes("Synthetic recycle failure")));
        assert.equal(await readFile(join(root, "VIP", "Photos", "first.jpg"), "utf8"), "synthetic image data");
        assert.equal(Object.values(JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8")).deliveries)[0].status, "sent");
    } finally {
        globalThis.wskTrashError = "";
    }
});

test("A 429 waits for the longest Discord delay and retries the same nonce and attachment", async () => {
    const { root, posts, postTimes, uploadTimes } = await rendererFixture("rate-limit-post", { trashAfterSend: true });
    assert.equal(posts.length, 2);
    assert.equal(uploadTimes.length, 1);
    assert.ok(postTimes[1] - postTimes[0] >= 280);
    assert.equal(posts[0].body.nonce, posts[1].body.nonce);
    assert.deepEqual(posts[0].body.attachments, posts[1].body.attachments);
    assert.equal(Object.values(JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8")).deliveries).length, 1);
    await assert.rejects(readFile(join(root, "VIP", "Photos", "first.jpg")), { code: "ENOENT" });
});

test("Upload 429s preserve their metadata and are retried after the cooldown", async () => {
    const { posts, uploadTimes } = await rendererFixture("rate-limit-upload");
    assert.equal(posts.length, 1);
    assert.equal(uploadTimes.length, 2);
    assert.ok(uploadTimes[1] - uploadTimes[0] >= 260);
});

test("Retry-After headers are honored even without a retry_after body", async () => {
    const { posts, postTimes } = await rendererFixture("rate-limit-header");
    assert.equal(posts.length, 2);
    assert.ok(postTimes[1] - postTimes[0] >= 260);
});

test("Repeated 429s stop after three retries and release a definitely-unsent reservation", async () => {
    const before = globalThis.wskTrashedFiles.length;
    const { root, posts } = await rendererFixture("rate-limit-exhausted", { trashAfterSend: true });
    assert.equal(posts.length, 4);
    assert.equal(globalThis.wskTrashedFiles.length, before);
    assert.equal(Object.keys(JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8")).deliveries).length, 0);
    assert.equal(await readFile(join(root, "VIP", "Photos", "first.jpg"), "utf8"), "synthetic image data");
});

test("Stop and account switches during cooldown do not retry or recycle", async () => {
    for (const mode of ["rate-limit-stop", "rate-limit-switch", "rate-limit-fallback"]) {
        const before = globalThis.wskTrashedFiles.length;
        const { root, posts } = await rendererFixture(mode, { trashAfterSend: true });
        assert.equal(posts.length, 1);
        assert.equal(globalThis.wskTrashedFiles.length, before);
        assert.equal(Object.keys(JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8")).deliveries).length, 0);
        assert.equal(await readFile(join(root, "VIP", "Photos", "first.jpg"), "utf8"), "synthetic image data");
    }
});

test("An exhausted bucket header delays the next upload across the whole queue", async () => {
    const { posts, postTimes, uploadTimes } = await rendererFixture("bucket-reset", { files: { "first.jpg": "one", "second.jpg": "two" } });
    assert.equal(posts.length, 2);
    assert.equal(uploadTimes.length, 2);
    assert.ok(uploadTimes[1] - postTimes[0] >= 6200);
    assert.ok(postTimes[1] - postTimes[0] >= 6200);
});

test("Stop followed by Start retains the known Discord cooldown", async () => {
    const { posts, postTimes, start, readPanel } = await rendererFixture("rate-limit-restart");
    assert.equal(posts.length, 1);
    start();
    const deadline = Date.now() + 1500;
    while (readPanel().find(node => node.type === "button" && node.props.children[0] === "Start").props.disabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(posts.length, 2);
    assert.ok(postTimes[1] - postTimes[0] >= 280);
});

test("Uncertain server errors never retry or recycle even with the option enabled", async () => {
    const before = globalThis.wskTrashedFiles.length;
    const { root, posts } = await rendererFixture("post-reject", { trashAfterSend: true });
    assert.equal(posts.length, 1);
    assert.equal(globalThis.wskTrashedFiles.length, before);
    assert.equal(Object.values(JSON.parse(await readFile(join(root, ".wsk-plugin-state.json"), "utf8")).deliveries)[0].status, "sending");
    assert.equal(await readFile(join(root, "VIP", "Photos", "first.jpg"), "utf8"), "synthetic image data");
});

if (process.env.WSK_TEST_ROOT) {
    test("The existing WSK configuration is readable without sending, hashing media or writing state", async () => {
        const root = process.env.WSK_TEST_ROOT;
        const stateFile = join(root, ".wsk-plugin-state.json");
        const before = await readFile(stateFile, "utf8").catch(error => {
            if (error.code === "ENOENT") return null;
            throw error;
        });
        const snapshot = await native.inspect(caller, root, 5, 1);
        assert.equal(snapshot.configuration.routes.length, 13);
        assert.equal(snapshot.configuration.routes.filter(route => route.server === "VIP").length, 9);
        assert.equal(snapshot.configuration.routes.filter(route => route.server === "Velvet").length, 4);
        const after = await readFile(stateFile, "utf8").catch(error => {
            if (error.code === "ENOENT") return null;
            throw error;
        });
        assert.equal(after, before);
    });
}

after(async () => {
    const resolved = await realpath(workspace);
    const temporary = await realpath(tmpdir());
    const part = relative(temporary, resolved);
    assert.ok(!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`) && basename(resolved).startsWith("wsk-plugin-test-"));
    await rm(resolved, { recursive: true, force: true });
});

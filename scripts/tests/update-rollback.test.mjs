/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { buildFiles, verifyBuild, writeBuildInfo } from "../lib/build-info.mjs";

const require = createRequire(import.meta.url);
const compiled = await build({
    entryPoints: ["src/main/updater/rollback.ts"], bundle: true, platform: "node", format: "cjs", write: false,
    define: { VERSION: "TEST_VERSION" },
    plugins: [{ name: "test-boundaries", setup(builder) {
        builder.onResolve({ filter: /^@main\/(bootGuard|utils\/constants|utils\/relaunch)$/ }, args => ({ path: args.path, external: true }));
    } }], external: ["electron", "original-fs"]
});

function fill(directory, version) {
    fs.mkdirSync(directory, { recursive: true });
    for (const file of buildFiles) fs.writeFileSync(join(directory, file), `${version} ${file}`);
    writeBuildInfo(directory, version);
}

function setup(t) {
    const root = fs.mkdtempSync(join(tmpdir(), "moggcord-rollback-test-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const active = join(root, "active"), mirror = join(root, "mirror"), data = join(root, "data");
    fs.mkdirSync(data);
    for (const directory of [active, mirror]) fill(directory, "1.2.3");

    function start(version) {
        const app = new EventEmitter(), forgotten = [], relaunches = [];
        const module = { exports: {} };
        const mocks = {
            electron: { app }, "original-fs": fs,
            "@main/bootGuard": { forgetFailedStarts: () => forgotten.push(true) },
            "@main/utils/constants": { DATA_DIR: data },
            "@main/utils/relaunch": { relaunchApp: () => relaunches.push(true) }
        };
        vm.runInNewContext(compiled.outputFiles[0].text, { require: name => mocks[name] ?? require(name), module, exports: module.exports, TEST_VERSION: version, process, URL, console: { error() {} } });
        module.exports.initUpdateRollback();

        const webContents = Object.assign(new EventEmitter(), { url: "https://discord.com/app", getURL() { return this.url; } });
        app.emit("browser-window-created", {}, { webContents });
        return { ...module.exports, webContents, forgotten, relaunches, load: (url = "https://discord.com/app") => { webContents.url = url; webContents.emit("did-finish-load"); } };
    }

    function update(updater) {
        updater.keepPreviousVersion("v1.2.4", active, [active, mirror]);
        for (const directory of [active, mirror]) fill(directory, "1.2.4");
    }

    const installed = () => [active, mirror].map(directory => verifyBuild(directory).version);
    return { data, start, update, installed };
}

test("an update that never comes up is undone and not offered again for a day", t => {
    const { data, start, update, installed } = setup(t);
    update(start("1.2.3"));
    for (let failed = 0; failed < 2; failed++) {
        const { load, relaunches } = start("1.2.4");
        load();
        assert.equal(relaunches.length, 0);
        assert.deepEqual(installed(), ["1.2.4", "1.2.4"]);
    }

    const third = start("1.2.4");
    third.load();
    assert.equal(third.relaunches.length, 1);
    assert.equal(third.forgotten.length, 1);
    assert.deepEqual(installed(), ["1.2.3", "1.2.3"]);

    const after = start("1.2.3");
    assert.equal(after.takeRollbackNotice(), "1.2.4");
    assert.equal(after.takeRollbackNotice(), null);
    assert.equal(after.isRejectedUpdate("v1.2.4"), true);
    assert.equal(after.isRejectedUpdate("v1.2.5"), false);
    for (let load = 0; load < 5; load++) after.load();
    assert.equal(after.relaunches.length, 0);

    const file = join(data, "update-rejected.json");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), at: Date.now() - 25 * 60 * 60_000 }));
    assert.equal(after.isRejectedUpdate("v1.2.4"), false);
});

test("a confirmed update stays, and only its own version can confirm it", t => {
    const { start, update, installed } = setup(t);
    const old = start("1.2.3");
    update(old);
    old.confirmUpdate("1.2.3");
    const updated = start("1.2.4");
    updated.load();
    updated.load();
    updated.confirmUpdate("1.2.4");
    for (let load = 0; load < 5; load++) updated.load();
    assert.equal(updated.relaunches.length, 0);
    assert.equal(updated.takeRollbackNotice(), null);
    assert.deepEqual(installed(), ["1.2.4", "1.2.4"]);

    const again = setup(t);
    const before = again.start("1.2.3");
    again.update(before);
    before.confirmUpdate("1.2.3");
    for (let load = 0; load < 3; load++) before.load();
    assert.equal(before.relaunches.length, 1);
});

test("the login page, popouts, other sites and a missing connection say nothing about an update", t => {
    const { start, update, installed } = setup(t);
    update(start("1.2.3"));
    const { load, webContents, relaunches } = start("1.2.4");
    for (let round = 0; round < 4; round++) {
        for (const url of ["https://discord.com/login", "https://discord.com/popout", "file:///splash/index.html", "https://example.com/app"]) load(url);
        load();
        webContents.emit("did-navigate-in-page", {}, "https://discord.com/login");
        webContents.emit("did-fail-load", {}, -106, "", "", true);
        load();
    }
    assert.equal(relaunches.length, 0);
    assert.deepEqual(installed(), ["1.2.4", "1.2.4"]);
});

test("a damaged copy or another install in the meantime is never put back", t => {
    const damaged = setup(t);
    damaged.update(damaged.start("1.2.3"));
    fs.writeFileSync(join(damaged.data, "previous-version", "renderer.js"), "cut off");
    const { load, relaunches } = damaged.start("1.2.4");
    for (let count = 0; count < 4; count++) load();
    assert.equal(relaunches.length, 0);
    assert.deepEqual(damaged.installed(), ["1.2.4", "1.2.4"]);

    const replaced = setup(t);
    replaced.update(replaced.start("1.2.3"));
    const installer = replaced.start("1.2.5");
    for (let count = 0; count < 4; count++) installer.load();
    assert.equal(installer.relaunches.length, 0);
    assert.deepEqual(replaced.installed(), ["1.2.4", "1.2.4"]);
});

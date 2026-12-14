/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import ts from "typescript";

const sourceURL = "https://discord.com/assets/web.7313b47fcaa51471.js";
const sourceSHA256 = "738c2dd294de17724f70c0757060abd49d6d1954cdfd2fa508f61af848b69198";
const sourceBytes = 13530651;
const maximumBytes = 20 * 1024 * 1024;
export const proof = JSON.parse(await readFile(new URL("./fixtures/driverless-source-proof.json", import.meta.url), "utf8"));
assert.equal(proof.sourceURL, sourceURL);
assert.equal(proof.sourceSHA256, sourceSHA256);
assert.equal(proof.sourceBytes, sourceBytes);

async function loadSource() {
    const localPath = process.env.MOGGCORD_SOUNDBOARD_FIXTURE_PATH;
    if (localPath) {
        const info = await stat(localPath);
        assert(info.isFile() && info.size <= maximumBytes, "The selected local Discord fixture must be a regular file no larger than 20 MiB.");
        return readFile(localPath);
    }
    const response = await fetch(sourceURL, {
        signal: AbortSignal.timeout(30_000), redirect: "error", credentials: "omit",
        headers: { Accept: "text/javascript, application/javascript" }
    });
    if (!response.ok || !response.body) throw new Error(`The pinned public Discord fixture is unavailable (HTTP ${response.status}).`);
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maximumBytes) throw new Error("The Discord fixture exceeds 20 MiB.");
    const chunks = [];
    let total = 0;
    const reader = response.body.getReader();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maximumBytes) {
                await reader.cancel();
                throw new Error("The Discord fixture exceeds 20 MiB.");
            }
            chunks.push(value);
        }
    } finally { reader.releaseLock(); }
    return Buffer.concat(chunks, total);
}

async function loadFixtures() {
    const bytes = await loadSource();
    assert.equal(bytes.length, sourceBytes, "The pinned Discord fixture byte count changed.");
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sourceSHA256, "The pinned Discord fixture SHA256 changed.");
    const ast = ts.createSourceFile("pinned-discord.js", bytes.toString("utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    assert.equal(ast.parseDiagnostics.length, 0, "The pinned Discord fixture did not parse.");
    const wanted = new Set(["205693", "510098", "24898", "574381", "396574"]);
    const modules = new Map();
    function visit(node) {
        if (ts.isMethodDeclaration(node) && ts.isNumericLiteral(node.name) && wanted.has(node.name.text)) {
            assert(!modules.has(node.name.text), "A pinned Discord module was ambiguous.");
            modules.set(node.name.text, node.getText(ast));
        }
        ts.forEachChild(node, visit);
    }
    visit(ast);
    assert.equal(modules.size, wanted.size, "A required pinned Discord module was absent.");
    for (const [name, expected] of Object.entries(proof.modules)) {
        const value = modules.get(String(expected.id));
        assert.equal(Buffer.byteLength(value), expected.bytes, `The ${name} fixture length changed.`);
        assert.equal(createHash("sha256").update(value).digest("hex"), expected.sha256, `The ${name} fixture SHA256 changed.`);
    }
    const browser = modules.get("510098");
    const browserAst = ts.createSourceFile("pinned-browser-module.js", `({${browser}})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const enables = [];
    function findEnable(node) {
        if (ts.isClassDeclaration(node) && node.name?.text === "j")
            for (const member of node.members)
                if (ts.isMethodDeclaration(member) && member.name.getText(browserAst) === "enable") enables.push(member.getText(browserAst));
        ts.forEachChild(node, findEnable);
    }
    findEnable(browserAst);
    assert.equal(enables.length, 1, "The actual Discord audio enable method was not unique.");
    assert.equal(enables[0].length, proof.checks.audioEnableCharacters);
    return {
        fixture: { url: sourceURL, sha256: sourceSHA256, bytes: sourceBytes, factory: modules.get("205693"), browser, audioEnable: enables[0] },
        daveFixture: { sourceURL, sha256: sourceSHA256, modules: Object.fromEntries(["24898", "574381", "396574"].map(id => [id, modules.get(id)])) }
    };
}

const fixtures = loadFixtures();
export const { fixture, daveFixture } = await fixtures;

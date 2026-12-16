/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Runs the packaged macOS or Linux installer in its verification mode, which
// checks the desktop build it ships, and saves the report for the release.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const platform = process.platform;
const root = resolve("release/platform-installers");
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
let binary, cleanup = () => {};
if (platform === "darwin") {
    const programs = join(root, "Moggcord Installer.app", "Contents", "MacOS");
    binary = join(programs, readdirSync(programs).find(name => name !== "moggcord-patch"));
} else {
    // The AppImage is unpacked so the check needs no FUSE on the build machine.
    const scratch = mkdtempSync(join(tmpdir(), "moggcord-appimage-"));
    cleanup = () => rmSync(scratch, { recursive: true, force: true });
    execFileSync(join(root, "Moggcord-Installer-Linux.AppImage"), ["--appimage-extract"], { cwd: scratch, stdio: "ignore" });
    const programs = join(scratch, "squashfs-root", "usr", "bin");
    binary = join(programs, readdirSync(programs).find(name => name !== "moggcord-patch"));
}
try {
    if (!existsSync(join(binary, "..", "moggcord-patch"))) throw new Error("The packaged installer has no moggcord-patch helper next to it.");
    let stdout;
    try {
        stdout = execFileSync(binary, ["--verify-package"], { encoding: "utf8", timeout: 90000, maxBuffer: 4 * 1024 * 1024 });
    } catch (error) {
        process.stderr.write(error.stdout?.toString() || ""); process.stderr.write(error.stderr?.toString() || ""); throw error;
    }
    const line = stdout.trim().split("\n").findLast(value => value.startsWith('{"'));
    const report = line && JSON.parse(line);
    const expected = platform === "darwin" ? "macos" : "linux";
    if (!report?.verified || report.platform !== expected || report.version !== version) throw new Error("The packaged installer did not report a verified build.");
    writeFileSync(join(root, `installer-verification-${expected}.json`), JSON.stringify(report, null, 2));
    process.stdout.write(JSON.stringify(report) + "\n");
} finally { cleanup(); }

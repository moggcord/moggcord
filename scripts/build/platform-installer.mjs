/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Builds the Rust installer for macOS (universal DMG) or Linux (AppImage and
// DEB) with the verified desktop build and the moggcord-patch helper inside.
// Needs Rust, and on Linux the WebKitGTK development packages Tauri lists.

import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyBuild } from "../lib/build-info.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const platform = process.argv.includes("--platform") ? process.argv[process.argv.indexOf("--platform") + 1] : process.platform;
if (!["darwin", "linux"].includes(platform)) throw new Error("Choose --platform darwin or --platform linux.");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
verifyBuild(join(root, "dist", "desktop"), pkg.version);

const workspace = join(root, "installer");
const output = join(root, "release", "platform-installers");
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", cwd: workspace, ...options });
const cargo = args => run("cargo", [...args, "--locked", "--release", "--manifest-path", join(workspace, "Cargo.toml")]);
const binaries = join(workspace, "app", "binaries");
mkdirSync(binaries, { recursive: true });
// build.rs writes the interface here; the Tauri CLI only checks that the folder exists.
mkdirSync(join(workspace, "app", "ui"), { recursive: true });
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });

if (platform === "darwin") {
    const targets = ["aarch64-apple-darwin", "x86_64-apple-darwin"];
    run("rustup", ["target", "add", ...targets]);
    for (const target of targets) {
        cargo(["build", "-p", "moggcord-patch", "--target", target]);
        // Tauri builds each architecture on its own before it joins them, and looks for the helper of each.
        copyFileSync(join(workspace, "target", target, "release", "moggcord-patch"), join(binaries, `moggcord-patch-${target}`));
    }
    run("lipo", ["-create", "-output", join(binaries, "moggcord-patch-universal-apple-darwin"),
        ...targets.map(target => join(workspace, "target", target, "release", "moggcord-patch"))]);
    run("npx", ["--yes", "@tauri-apps/cli@2", "build", "--ci", "--target", "universal-apple-darwin", "--bundles", "app,dmg"], { cwd: join(workspace, "app") });
    const bundle = join(workspace, "target", "universal-apple-darwin", "release", "bundle");
    cpSync(join(bundle, "macos", "Moggcord Installer.app"), join(output, "Moggcord Installer.app"), { recursive: true, verbatimSymlinks: true });
    const dmg = readdirSync(join(bundle, "dmg")).find(name => name.endsWith(".dmg"));
    copyFileSync(join(bundle, "dmg", dmg), join(output, "Moggcord-Installer-macOS.dmg"));
} else {
    const target = "x86_64-unknown-linux-gnu";
    cargo(["build", "-p", "moggcord-patch", "--target", target]);
    copyFileSync(join(workspace, "target", target, "release", "moggcord-patch"), join(binaries, `moggcord-patch-${target}`));
    run("npx", ["--yes", "@tauri-apps/cli@2", "build", "--ci", "--bundles", "appimage,deb"], { cwd: join(workspace, "app") });
    const bundle = join(workspace, "target", "release", "bundle");
    const pick = (folder, extension) => join(bundle, folder, readdirSync(join(bundle, folder)).find(name => name.endsWith(extension)));
    copyFileSync(pick("appimage", ".AppImage"), join(output, "Moggcord-Installer-Linux.AppImage"));
    copyFileSync(pick("deb", ".deb"), join(output, "Moggcord-Installer-Linux.deb"));
}
process.stdout.write(`Built the ${platform} installer in ${output}\n`);

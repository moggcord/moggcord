/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Prepares the installer window from `installer-src` and packs the desktop
//! build into the Windows installer, then runs Tauri's own build step.

use std::fs;
use std::path::{Path, PathBuf};

fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let value = u32::from(chunk[0]) << 16 | u32::from(*chunk.get(1).unwrap_or(&0)) << 8 | u32::from(*chunk.get(2).unwrap_or(&0));
        for index in 0..4 {
            if index <= chunk.len() { text.push(TABLE[(value >> (18 - index * 6) & 63) as usize] as char); } else { text.push('='); }
        }
    }
    text
}

fn read(path: &Path) -> Vec<u8> {
    println!("cargo:rerun-if-changed={}", path.display());
    fs::read(path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let source = manifest.join("..").join("..").join("installer-src");
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap();

    let mut html = String::from_utf8(read(&source.join("index.html"))).unwrap()
        .replace("{{FONT_BASE64}}", &base64(&read(&source.join("fonts").join("GeistVariable.woff2"))))
        .replace("{{ICON_BASE64}}", &format!("data:image/png;base64,{}", base64(&read(&source.join("moggcord-pfp.png")))))
        .replace("{{DISCORD_BASE64}}", &base64(&read(&source.join("discord-icon.png"))))
        .replace("{{CANARY_BASE64}}", &base64(&read(&source.join("discord-canary-icon.png"))));
    if os != "windows" {
        let mac = os == "macos";
        html = html.replace("Windows x64", if mac { "macOS · Intel & Apple Silicon" } else { "Linux x64" })
            .replace("Choose a Discord folder or Discord.exe.", if mac { "Choose your Discord.app." } else { "Choose your Discord folder." })
            .replace("placeholder=\"C:\\…\\Discord\"", &format!("placeholder=\"{}\"", if mac { "/Applications/Discord.app" } else { "/usr/share/discord" }));
    }
    let ui = manifest.join("ui");
    fs::create_dir_all(&ui).unwrap();
    let page = ui.join("index.html");
    if fs::read_to_string(&page).ok().as_deref() != Some(html.as_str()) { fs::write(&page, html).unwrap(); }

    // The Windows installer carries the desktop build for offline installs.
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let archive = source.join("moggcord-dist.zip");
    println!("cargo:rerun-if-changed={}", archive.display());
    let bundled = if os == "windows" { fs::read(&archive).unwrap_or_default() } else { Vec::new() };
    fs::write(out.join("moggcord-dist.zip"), bundled).unwrap();

    tauri_build::build();
}

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Embeds Moggcord's web build (`pnpm buildWeb`) in the app, then runs
//! Tauri's own build step.

use std::fs;
use std::path::{Path, PathBuf};

fn collect(root: &Path, folder: &Path, files: &mut Vec<(String, PathBuf)>) {
    for entry in fs::read_dir(folder).unwrap_or_else(|error| panic!("{}: {error}", folder.display())) {
        let path = entry.unwrap().path();
        if path.is_dir() { collect(root, &path, files); continue; }
        let name = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
        files.push((name, path));
    }
}

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let web = manifest.join("..").join("..").join("dist").join("browser");
    let script = web.join("extension.js");
    let mut files = Vec::new();
    if script.is_file() {
        for name in ["extension.js", "extension.css"] { files.push((name.to_string(), web.join(name))); }
        collect(&web, &web.join("vendor"), &mut files);
    } else {
        // Lets `cargo test` run for the whole workspace; a release build checks the size of the app.
        println!("cargo:warning=Run `pnpm buildWeb` first: {} is missing, so this build has no Moggcord inside.", script.display());
        println!("cargo:rerun-if-changed={}", script.display());
    }
    let mut code = String::from("pub static FILES: &[(&str, &[u8])] = &[\n");
    for (name, path) in &files {
        println!("cargo:rerun-if-changed={}", path.display());
        code.push_str(&format!("    ({name:?}, include_bytes!({:?})),\n", fs::canonicalize(path).unwrap()));
    }
    code.push_str("];\n");
    fs::write(PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("web.rs"), code).unwrap();
    tauri_build::build();
}

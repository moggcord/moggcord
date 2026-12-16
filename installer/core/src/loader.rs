/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! The tiny loader Discord runs instead of its own `app.asar`. It finds
//! Moggcord's `patcher.js` and hands over; Discord's original archive stays
//! next to it as `_app.asar`.

use anyhow::Result;
use std::fs;
use std::path::Path;

/// The loader script for a Moggcord build in `dist_dir`.
pub fn script(dist_dir: &Path) -> String {
    let candidate = |path: &Path| {
        let text = path.to_string_lossy().replace('\\', "/");
        format!("    {},\n", serde_json::to_string(&text).expect("strings always serialize"))
    };
    format!(
        "// Moggcord Injector\n\
         \"use strict\";\n\
         const fs = require(\"fs\");\n\
         const path = require(\"path\");\n\
         const candidates = [\n{}{}    path.join(path.dirname(process.execPath), \"resources\", \"dist\", \"patcher.js\")\n];\n\
         const patcher = candidates.find(file => {{ try {{ return fs.existsSync(file); }} catch {{ return false; }} }});\n\
         if (!patcher) throw new Error(\"[Moggcord] patcher.js not found. Open the Moggcord Installer and choose Repair.\");\n\
         process.env.MOGGCORD_PATCHER_DIR = path.dirname(patcher);\n\
         require(patcher);\n",
        candidate(&dist_dir.join("patcher.js")),
        candidate(&dist_dir.join("desktop").join("patcher.js")),
    )
}

/// `package.json` of the unpacked `app` folder, which marks a Moggcord install.
pub const FOLDER_PACKAGE: &str = "{\"name\":\"moggcord\",\"main\":\"index.js\"}";
/// `package.json` inside the loader archive. Discord checks this name.
pub const ARCHIVE_PACKAGE: &str = "{\"name\":\"discord\",\"main\":\"index.js\"}";

/// Writes `resources/app` with the loader.
pub fn write_folder(app_dir: &Path, dist_dir: &Path) -> Result<()> {
    fs::create_dir_all(app_dir)?;
    fs::write(app_dir.join("package.json"), FOLDER_PACKAGE)?;
    fs::write(app_dir.join("index.js"), script(dist_dir))?;
    Ok(())
}

/// Writes the loader as an archive at `archive`.
pub fn write_archive(archive: &Path, dist_dir: &Path) -> Result<()> {
    let script = script(dist_dir);
    crate::asar::write(archive, &[("index.js", script.as_bytes()), ("package.json", ARCHIVE_PACKAGE.as_bytes())])
}

/// True when `package_json` names the package `moggcord`, whatever its formatting.
pub fn is_moggcord_package(package_json: &Path) -> bool {
    fs::read(package_json).ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|value| value.get("name").and_then(|name| name.as_str()).map(|name| name.eq_ignore_ascii_case("moggcord")))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loader_points_at_the_build_and_parses_as_json_strings() {
        let script = script(Path::new(r"C:\Users\a\AppData\Local\Moggcord\dist"));
        assert!(script.contains("\"C:/Users/a/AppData/Local/Moggcord/dist/patcher.js\""));
        assert!(script.contains("\"C:/Users/a/AppData/Local/Moggcord/dist/desktop/patcher.js\""));
        assert!(script.ends_with("require(patcher);\n"));
    }

    #[test]
    fn recognizes_moggcord_regardless_of_whitespace() {
        let dir = tempfile::tempdir().unwrap();
        let package = dir.path().join("package.json");
        fs::write(&package, "{ \"name\" : \"Moggcord\" }").unwrap();
        assert!(is_moggcord_package(&package));
        fs::write(&package, "{\"name\":\"vencord\",\"description\":\"not moggcord\"}").unwrap();
        assert!(!is_moggcord_package(&package));
        fs::write(&package, "{broken").unwrap();
        assert!(!is_moggcord_package(&package));
    }
}

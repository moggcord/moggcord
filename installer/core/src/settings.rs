/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// The settings a first installation starts with.
pub const DEFAULTS: &str = include_str!("../../../installer-src/default-settings.json");

/// Writes the default settings unless valid settings already exist. A broken
/// file is kept next to the new one before it is replaced.
pub fn install_defaults(settings_file: &Path) {
    if serde_json::from_str::<serde_json::Value>(DEFAULTS).is_err() { return; }
    let result = (|| -> std::io::Result<()> {
        if let Some(parent) = settings_file.parent() { fs::create_dir_all(parent)?; }
        if let Ok(existing) = fs::read_to_string(settings_file) {
            if !existing.trim().is_empty() {
                if serde_json::from_str::<serde_json::Value>(&existing).is_ok() { return Ok(()); }
                let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);
                let mut backup = settings_file.as_os_str().to_owned();
                backup.push(format!(".broken-{stamp}"));
                fs::copy(settings_file, backup)?;
            }
        }
        fs::write(settings_file, DEFAULTS)
    })();
    if let Err(error) = result {
        crate::log::write(format!("Default settings could not be written to {}: {error}", settings_file.display()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_valid_settings_and_saves_broken_ones() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings").join("settings.json");
        install_defaults(&file);
        assert_eq!(fs::read_to_string(&file).unwrap(), DEFAULTS);
        fs::write(&file, "{\"mine\":true}").unwrap();
        install_defaults(&file);
        assert_eq!(fs::read_to_string(&file).unwrap(), "{\"mine\":true}");
        fs::write(&file, "{broken").unwrap();
        install_defaults(&file);
        assert_eq!(fs::read_to_string(&file).unwrap(), DEFAULTS);
        let backups = fs::read_dir(file.parent().unwrap()).unwrap().filter(|entry| {
            entry.as_ref().unwrap().file_name().to_string_lossy().contains(".broken-")
        }).count();
        assert_eq!(backups, 1);
    }
}

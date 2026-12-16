/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Checks a desktop build against its `build-info.json` fingerprints.

use crate::fsutil::{sha256_file, sha256_hex};
use anyhow::{anyhow, bail, Context, Result};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::{Cursor, Read};
use std::path::Path;

/// The files every desktop build carries with a fingerprint.
pub const BUILD_FILES: [&str; 5] = ["patcher.js", "preload.js", "renderer.js", "renderer.css", "community-service.cjs"];

fn expected<'a>(info: &'a Value, version: Option<&str>) -> Result<&'a Value> {
    let found = info.get("version").and_then(Value::as_str).unwrap_or("");
    if crate::version::Version::parse_release(found).is_none() || found.starts_with('v') {
        bail!("The release archive has no valid version.");
    }
    if let Some(version) = version {
        if found != version.trim_start_matches('v') {
            bail!("The release archive contains a different version. Please report this release on GitHub.");
        }
    }
    info.get("files").ok_or_else(|| anyhow!("The release archive has no file fingerprints."))
}

/// Verifies a build folder and returns its version.
pub fn verify_dir(directory: &Path, version: Option<&str>) -> Result<String> {
    let text = std::fs::read(directory.join("build-info.json")).context("The Moggcord build has no build-info.json.")?;
    let info: Value = serde_json::from_slice(&text).context("build-info.json is damaged.")?;
    let files = expected(&info, version)?;
    for file in BUILD_FILES {
        let actual = sha256_file(&directory.join(file)).ok();
        if actual.as_deref() != files.get(file).and_then(Value::as_str) {
            bail!("The release archive contains an incomplete or changed {file}.");
        }
    }
    Ok(info["version"].as_str().unwrap_or_default().to_string())
}

/// Verifies the desktop build inside a ZIP archive and returns
/// `{"version":…,"files":{…}}`, the report the release pipeline checks.
pub fn verify_zip(archive: &[u8], version: &str) -> Result<String> {
    if archive.is_empty() { bail!("The installer contains no desktop archive."); }
    let mut zip = zip::ZipArchive::new(Cursor::new(archive)).context("The embedded desktop archive is damaged.")?;
    let read = |zip: &mut zip::ZipArchive<Cursor<&[u8]>>, name: &str| -> Result<Vec<u8>> {
        let mut entry = zip.by_name(name).map_err(|_| anyhow!("Missing desktop file: {name}"))?;
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes)?;
        Ok(bytes)
    };
    let info: Value = serde_json::from_slice(&read(&mut zip, "build-info.json").map_err(|_| anyhow!("The desktop archive has no build information."))?)?;
    if info.get("version").and_then(Value::as_str) != Some(version) {
        bail!("The installer and embedded desktop versions do not match.");
    }
    let files = expected(&info, Some(version))?;
    let mut fingerprints = BTreeMap::new();
    for file in BUILD_FILES {
        let fingerprint = sha256_hex(&read(&mut zip, file)?);
        if files.get(file).and_then(Value::as_str) != Some(fingerprint.as_str()) {
            bail!("The embedded desktop file is damaged: {file}");
        }
        fingerprints.insert(file, fingerprint);
    }
    Ok(serde_json::json!({ "version": version, "files": fingerprints }).to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    pub fn build_dir(directory: &Path, version: &str) {
        std::fs::create_dir_all(directory).unwrap();
        let mut files = serde_json::Map::new();
        for file in BUILD_FILES {
            let body = format!("// Moggcord fixture\n{file}");
            std::fs::write(directory.join(file), &body).unwrap();
            files.insert(file.into(), sha256_hex(body.as_bytes()).into());
        }
        std::fs::write(directory.join("build-info.json"), serde_json::json!({ "version": version, "files": files }).to_string()).unwrap();
    }

    pub fn build_zip(version: &str) -> Vec<u8> {
        let dir = tempfile::tempdir().unwrap();
        build_dir(dir.path(), version);
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in BUILD_FILES.iter().copied().chain(["build-info.json"]) {
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(&std::fs::read(dir.path().join(name)).unwrap()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn verifies_folders_and_archives() {
        let dir = tempfile::tempdir().unwrap();
        build_dir(dir.path(), "1.18.42");
        assert_eq!(verify_dir(dir.path(), Some("v1.18.42")).unwrap(), "1.18.42");
        assert!(verify_dir(dir.path(), Some("1.18.43")).is_err());
        std::fs::write(dir.path().join("renderer.js"), "changed").unwrap();
        assert!(verify_dir(dir.path(), None).unwrap_err().to_string().contains("renderer.js"));

        let archive = build_zip("1.18.42");
        let report: Value = serde_json::from_str(&verify_zip(&archive, "1.18.42").unwrap()).unwrap();
        assert_eq!(report["version"], "1.18.42");
        assert_eq!(report["files"].as_object().unwrap().len(), BUILD_FILES.len());
        assert!(verify_zip(&archive, "1.18.43").is_err());
        assert!(verify_zip(&[], "1.18.42").is_err());
    }
}

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Gets the Moggcord desktop build onto this computer: the newest release
//! when online, otherwise the copy inside the installer.

use crate::fsutil::{copy_dir, is_dir, is_file, is_within, remove_dir_if_exists};
use crate::version::Version;
use crate::{log, Progress};
use anyhow::{anyhow, bail, Context, Result};
use serde_json::Value;
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The release archive with the desktop build.
pub const ARCHIVE: &str = "moggcord-dist.zip";
/// Files without which Discord cannot start Moggcord.
const CRITICAL: [&str; 6] = ["patcher.js", "preload.js", "renderer.js", "renderer.css", "package.json", "build-info.json"];

/// Where release information comes from. Tests point this at a local server.
#[derive(Clone, Debug)]
pub struct Releases {
    pub api: String,
}

impl Default for Releases {
    fn default() -> Self { Releases { api: format!("https://api.github.com/repos/{}", crate::REPOSITORY) } }
}

/// What the installer needs to provide a build.
pub struct Source {
    pub releases: Releases,
    /// The installer's own version.
    pub version: String,
    /// The build packed into the installer, if any.
    pub bundled: &'static [u8],
    /// A `dist` folder next to the installer for development.
    pub local_override: Option<PathBuf>,
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(15)).timeout_read(Duration::from_secs(30))
        .user_agent("Moggcord-Installer/2.0").build()
}

fn get_json(agent: &ureq::Agent, url: &str) -> Result<Value> {
    let response = agent.get(url).set("Accept", "application/vnd.github.v3+json").call().map_err(|error| match error {
        ureq::Error::Status(code, _) => anyhow!("GitHub answered {code}. The release may not be published yet."),
        ureq::Error::Transport(transport) => anyhow!("Could not reach GitHub: {transport}. Check your internet connection."),
    })?;
    Ok(response.into_json()?)
}

fn asset_url(release: &Value, name: &str) -> Option<String> {
    release.get("assets")?.as_array()?.iter()
        .filter_map(|asset| asset.get("browser_download_url")?.as_str())
        .find(|url| url.ends_with(name)).map(str::to_string)
}

/// Puts a verified build in `dist_dir`. Returns where Discord should load it from.
pub fn ensure(dist_dir: &Path, source: &Source, progress: &dyn Progress) -> Result<PathBuf> {
    if let Some(local) = source.local_override.as_ref().filter(|local| is_file(&local.join("patcher.js"))) {
        progress.report(2.0, "Using local development files...", None);
        return Ok(local.clone());
    }
    match download_latest(dist_dir, source, progress) {
        Ok(true) => return Ok(dist_dir.to_path_buf()),
        Ok(false) => {}
        Err(error) => {
            log::write(format!("Online download failed: {error:#}"));
            progress.report(2.0, &format!("Online download failed ({error}). Trying bundled files..."), None);
        }
    }
    log::write("Using the Moggcord files bundled with this installer.");
    if source.bundled.is_empty() { bail!("Could not obtain Moggcord files. Check your internet connection or download a newer installer."); }
    crate::build_info::verify_zip(source.bundled, &source.version)?;
    progress.report(75.0, "Preparing bundled files...", None);
    extract(source.bundled, dist_dir, progress)?;
    Ok(dist_dir.to_path_buf())
}

/// Downloads the newest release build. `Ok(false)` means the installer's own
/// build is newer and should be used instead.
pub fn download_latest(dist_dir: &Path, source: &Source, progress: &dyn Progress) -> Result<bool> {
    progress.report(2.0, "Fetching latest release information...", None);
    let agent = agent();
    let release = get_json(&agent, &format!("{}/releases/latest", source.releases.api))?;
    let tag = release.get("tag_name").and_then(Value::as_str).unwrap_or_default().to_string();
    if let (Some(published), Some(own)) = (Version::parse_release(&tag), Version::parse_release(&source.version)) {
        if published < own {
            progress.report(2.0, "This installer includes newer Moggcord files. Loading bundled files...", None);
            return Ok(false);
        }
    }
    let mut url = asset_url(&release, ARCHIVE);
    if url.is_none() && Version::parse_release(&tag).is_some() {
        // Installer-only releases keep the technical files in a matching updates release.
        let updates_tag = format!("updates-v{}", tag.trim_start_matches('v'));
        let updates = get_json(&agent, &format!("{}/releases/tags/{updates_tag}", source.releases.api))?;
        if updates.get("tag_name").and_then(Value::as_str) != Some(updates_tag.as_str()) {
            bail!("The update files do not match the selected release.");
        }
        url = asset_url(&updates, ARCHIVE);
    }
    let url = url.ok_or_else(|| anyhow!("'{ARCHIVE}' not found in the GitHub release. The release may not be published yet."))?;
    log::write(format!("Downloading Moggcord {tag} from {url}"));
    progress.report(5.0, &format!("Downloading Moggcord {}...", if tag.is_empty() { "latest" } else { &tag }), None);
    let response = agent.get(&url).call().map_err(|error| anyhow!("The download failed: {error}"))?;
    let total = response.header("Content-Length").and_then(|value| value.parse::<u64>().ok()).unwrap_or(348 * 1024 * 1024);
    let mut reader = response.into_reader();
    let mut bytes = Vec::new();
    let mut buffer = vec![0u8; 80 * 1024];
    let mut last = 0.0;
    loop {
        let count = reader.read(&mut buffer).context("The download was interrupted.")?;
        if count == 0 { break; }
        bytes.extend_from_slice(&buffer[..count]);
        let percent = bytes.len() as f64 / total as f64 * 100.0;
        if percent - last >= 0.5 || percent >= 100.0 {
            last = percent;
            let megabyte = 1024.0 * 1024.0;
            progress.report(5.0 + percent.min(100.0) * 0.70, "Downloading Moggcord...", Some((bytes.len() as f64 / megabyte, total as f64 / megabyte)));
        }
    }
    progress.report(75.0, "Preparing extraction...", None);
    extract(&bytes, dist_dir, progress)?;
    if !tag.is_empty() { let _ = fs::write(dist_dir.join("version.txt"), tag.trim()); }
    Ok(is_file(&dist_dir.join("patcher.js")))
}

/// Unpacks a build archive beside `dist_dir` and swaps it in. Entries that
/// would land outside the folder are skipped.
pub fn extract(archive: &[u8], dist_dir: &Path, progress: &dyn Progress) -> Result<()> {
    let staging = with_suffix(dist_dir, ".new");
    remove_dir_if_exists(&staging)?;
    fs::create_dir_all(&staging)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(archive)).context("The Moggcord package is damaged.")?;
    let total = zip.len().max(1);
    let mut last = 0.0;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index)?;
        let name = entry.name().replace('\\', "/");
        let relative = name.trim_start_matches('/');
        if relative.split('/').any(|part| part == "..") { continue; }
        let target = staging.join(relative);
        if !is_within(&target, &staging) { continue; }
        if entry.is_dir() || name.ends_with('/') {
            fs::create_dir_all(&target)?;
        } else {
            if let Some(parent) = target.parent() { fs::create_dir_all(parent)?; }
            let mut bytes = Vec::with_capacity(entry.size() as usize);
            entry.read_to_end(&mut bytes)?;
            fs::File::create(&target)?.write_all(&bytes)?;
        }
        let percent = (index + 1) as f64 / total as f64 * 100.0;
        if percent - last >= 1.0 || percent >= 100.0 {
            last = percent;
            progress.report(75.0 + percent * 0.15, &format!("Extracting files ({}/{})...", index + 1, total), None);
        }
    }
    if !is_file(&staging.join("patcher.js")) {
        let _ = remove_dir_if_exists(&staging);
        bail!("The Moggcord package is incomplete.");
    }
    replace(&staging, dist_dir)
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut text = path.as_os_str().to_owned();
    text.push(suffix);
    PathBuf::from(text)
}

/// Swaps `staging` into `dist_dir`. When Discord still holds the old folder,
/// the files are updated in place instead.
fn replace(staging: &Path, dist_dir: &Path) -> Result<()> {
    if let Some(parent) = dist_dir.parent() { fs::create_dir_all(parent)?; }
    if !is_dir(dist_dir) {
        fs::rename(staging, dist_dir)?;
        return Ok(());
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0);
    let previous = with_suffix(dist_dir, &format!(".old-{stamp}"));
    if let Err(error) = fs::rename(dist_dir, &previous) {
        log::write(format!("The Moggcord folder is in use, updating its files in place: {error}"));
        copy_over(staging, dist_dir, true)?;
        remove_dir_if_exists(staging)?;
        return Ok(());
    }
    if let Err(error) = fs::rename(staging, dist_dir) {
        fs::rename(&previous, dist_dir)?;
        bail!("The new Moggcord files could not be put in place. {error}");
    }
    let name = dist_dir.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
    if let Some(parent) = dist_dir.parent() {
        for entry in fs::read_dir(parent)?.flatten() {
            if entry.file_name().to_string_lossy().starts_with(&format!("{name}.old-")) && fs::remove_dir_all(entry.path()).is_err() {
                log::write(format!("An old Moggcord folder is still in use and was kept: {}", entry.path().display()));
            }
        }
    }
    Ok(())
}

fn copy_over(source: &Path, destination: &Path, top_level: bool) -> Result<()> {
    fs::create_dir_all(destination)?;
    for entry in fs::read_dir(source)?.flatten() {
        let target = destination.join(entry.file_name());
        if entry.file_type()?.is_dir() { copy_over(&entry.path(), &target, false)?; continue; }
        if let Err(error) = fs::copy(entry.path(), &target) {
            let name = entry.file_name().to_string_lossy().to_string();
            if top_level && CRITICAL.iter().any(|critical| critical.eq_ignore_ascii_case(&name)) {
                bail!("{name} is in use by another program. Close Discord completely and try again.");
            }
            log::write(format!("Skipped {}: {error}", entry.path().display()));
        }
    }
    Ok(())
}

/// Copies a verified build folder into `dist_dir` unless it already holds that
/// version. Used by the macOS and Linux installers, which ship the build.
pub fn install_bundled_folder(bundled: &Path, dist_dir: &Path, version: &str) -> Result<()> {
    crate::build_info::verify_dir(bundled, Some(version))?;
    if crate::build_info::verify_dir(dist_dir, Some(version)).is_ok() { return Ok(()); }
    fs::create_dir_all(dist_dir)?;
    for file in crate::build_info::BUILD_FILES.iter().chain(&["build-info.json"]) {
        fs::copy(bundled.join(file), dist_dir.join(file)).with_context(|| format!("Could not copy {file}"))?;
    }
    crate::build_info::verify_dir(dist_dir, Some(version))?;
    Ok(())
}

/// Copies a folder tree; re-exported for the installers' helper files.
pub fn copy_tree(source: &Path, destination: &Path) -> std::io::Result<()> { copy_dir(source, destination) }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::LogProgress;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn zip_of(files: &[(&str, &str)]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, body) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn extracts_safely_and_replaces_the_previous_build() {
        let dir = tempfile::tempdir().unwrap();
        let dist = dir.path().join("Moggcord").join("dist");
        extract(&zip_of(&[("patcher.js", "one"), ("../evil.js", "no"), ("sub/a.txt", "a")]), &dist, &LogProgress).unwrap();
        assert_eq!(fs::read_to_string(dist.join("patcher.js")).unwrap(), "one");
        assert!(!dir.path().join("Moggcord").join("evil.js").exists());
        extract(&zip_of(&[("patcher.js", "two")]), &dist, &LogProgress).unwrap();
        assert_eq!(fs::read_to_string(dist.join("patcher.js")).unwrap(), "two");
        assert!(!dist.join("sub").exists(), "the old build is replaced as a whole");
        assert_eq!(fs::read_dir(dir.path().join("Moggcord")).unwrap().count(), 1, "no staging or old folders stay behind");
        assert!(extract(&zip_of(&[("readme.txt", "x")]), &dist, &LogProgress).is_err());
        assert_eq!(fs::read_to_string(dist.join("patcher.js")).unwrap(), "two");
    }

    /// Serves canned answers and records every requested path.
    fn server(routes: Vec<(&'static str, Vec<u8>)>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let mut request = [0u8; 4096];
                let count = stream.read(&mut request).unwrap_or(0);
                let line = String::from_utf8_lossy(&request[..count]).lines().next().unwrap_or_default().to_string();
                let path = line.split_whitespace().nth(1).unwrap_or_default().to_string();
                log.lock().unwrap().push(path.clone());
                let body = routes.iter().find(|(route, _)| *route == path).map(|(_, body)| body.clone());
                let head = match &body { Some(body) => format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()), None => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into() };
                let _ = stream.write_all(head.as_bytes());
                if let Some(body) = body { let _ = stream.write_all(&body); }
            }
        });
        (base, seen)
    }

    #[test]
    fn downloads_the_version_matched_archive() {
        let archive = zip_of(&[("patcher.js", "fixture patcher")]);
        let (base, seen) = server_with_self_links(archive);
        let dir = tempfile::tempdir().unwrap();
        let source = Source { releases: Releases { api: base }, version: "1.18.99".into(), bundled: &[], local_override: None };
        assert!(download_latest(&dir.path().join("dist"), &source, &LogProgress).unwrap());
        assert_eq!(fs::read_to_string(dir.path().join("dist").join("patcher.js")).unwrap(), "fixture patcher");
        let requests = seen.lock().unwrap().clone();
        assert_eq!(requests, ["/releases/latest", "/releases/tags/updates-v1.18.99", "/files/moggcord-dist.zip"],
            "an installer-only release resolves its archive through the matching updates release");
    }

    /// A server whose release answers link back to itself.
    fn server_with_self_links(archive: Vec<u8>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let latest = r#"{"tag_name":"v1.18.99","assets":[]}"#.to_string();
        let updates = format!(r#"{{"tag_name":"updates-v1.18.99","assets":[{{"browser_download_url":"{base}/files/{ARCHIVE}"}}]}}"#);
        let routes: Vec<(String, Vec<u8>)> = vec![("/releases/latest".into(), latest.into_bytes()), ("/releases/tags/updates-v1.18.99".into(), updates.into_bytes()), (format!("/files/{ARCHIVE}"), archive)];
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let mut request = [0u8; 4096];
                let count = stream.read(&mut request).unwrap_or(0);
                let line = String::from_utf8_lossy(&request[..count]).lines().next().unwrap_or_default().to_string();
                let path = line.split_whitespace().nth(1).unwrap_or_default().to_string();
                log.lock().unwrap().push(path.clone());
                let body = routes.iter().find(|(route, _)| *route == path).map(|(_, body)| body.clone()).unwrap_or_default();
                let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        (base, seen)
    }

    #[test]
    fn keeps_a_newer_bundled_build_instead_of_an_older_release() {
        let (base, seen) = server(vec![("/releases/latest", br#"{"tag_name":"v1.18.98","assets":[]}"#.to_vec())]);
        let dir = tempfile::tempdir().unwrap();
        let source = Source { releases: Releases { api: base }, version: "1.18.99".into(), bundled: &[], local_override: None };
        assert!(!download_latest(&dir.path().join("dist"), &source, &LogProgress).unwrap());
        assert_eq!(seen.lock().unwrap().len(), 1);
        assert!(!dir.path().join("dist").exists());
    }
}

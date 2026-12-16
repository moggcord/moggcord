/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Keeps the Windows installer itself current. A newer installer is
//! downloaded, checked against GitHub's SHA-256 digest and its version
//! resource, started, and takes over once its window is ready.

use crate::fsutil::sha256_file;
use crate::version::Version;
use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

pub const ASSET: &str = "Moggcord-Installer.exe";
const MAX_SIZE: u64 = 512 * 1024 * 1024;
/// The product name both the old .NET and the Rust installer carry.
pub const PRODUCT_NAME: &str = "Moggcord Installer";
/// Prefix of the event a started installer sets once its window shows.
pub const READY_EVENT_PREFIX: &str = r"Local\MoggcordInstallerUpdate-";

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct UpdateStatus {
    /// `checking`, `downloading`, `launching`, `current` or `unavailable`.
    pub state: &'static str,
    pub message: String,
    pub percent: f64,
    pub error: String,
}

impl UpdateStatus {
    fn new(state: &'static str, message: impl Into<String>) -> Self {
        UpdateStatus { state, message: message.into(), percent: 0.0, error: String::new() }
    }
}

pub struct Updater<'a> {
    pub api: String,
    pub downloads: String,
    pub current: Version,
    pub cache: PathBuf,
    pub cancelled: &'a AtomicBool,
}

impl Updater<'_> {
    /// Checks for a newer installer and starts it through `launch`. Returns
    /// true when the new installer took over and this one should close.
    pub fn run(&self, report: &dyn Fn(UpdateStatus), launch: &dyn Fn(&Path) -> bool) -> bool {
        report(UpdateStatus::new("checking", "Checking for a newer installer…"));
        match self.try_update(report, launch) {
            Ok(Some(true)) => true,
            Ok(Some(false)) => {
                report(UpdateStatus { error: "The new installer could not be started.".into(), ..UpdateStatus::new("unavailable", "Opening your current installer.") });
                false
            }
            Ok(None) => { report(UpdateStatus::new("current", "Your installer is up to date.")); false }
            Err(error) => {
                crate::log::write(format!("Installer update unavailable: {error:#}"));
                report(UpdateStatus { error: error.to_string(), ..UpdateStatus::new("unavailable", "Opening your current installer.") });
                false
            }
        }
    }

    fn try_update(&self, report: &dyn Fn(UpdateStatus), launch: &dyn Fn(&Path) -> bool) -> Result<Option<bool>> {
        let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(8)).user_agent(&format!("Moggcord-Installer/{}", self.current)).build();
        let release: Value = agent.get(&format!("{}/releases/latest", self.api)).call()?.into_json()?;
        if release["draft"].as_bool() != Some(false) || release["prerelease"].as_bool() != Some(false) { return Ok(None); }
        let tag = release["tag_name"].as_str().unwrap_or_default();
        let version = Version::parse_release(tag).filter(|_| tag.starts_with('v')).ok_or_else(|| anyhow!("The installer release version is invalid."))?;
        if version <= self.current { return Ok(None); }
        let asset = release["assets"].as_array().and_then(|assets| assets.iter().find(|asset| asset["name"] == ASSET))
            .ok_or_else(|| anyhow!("The latest installer is not available yet."))?;
        let url = format!("{}/{tag}/{ASSET}", self.downloads);
        let digest = asset["digest"].as_str().and_then(|digest| digest.strip_prefix("sha256:")).unwrap_or_default().to_lowercase();
        let size = asset["size"].as_u64().unwrap_or(0);
        if asset["state"] != "uploaded" || asset["browser_download_url"].as_str() != Some(url.as_str())
            || digest.len() != 64 || !digest.bytes().all(|byte| byte.is_ascii_hexdigit()) || size == 0 || size > MAX_SIZE {
            bail!("The installer download could not be verified.");
        }
        let path = self.cache.join(version.to_string()).join(&digest).join(ASSET);
        if !is_valid(&path, &digest, size, &version) { self.download(&url, &path, &digest, size, &version, report)?; }
        if self.cancelled.load(Ordering::SeqCst) { bail!("The installer window was closed."); }
        report(UpdateStatus { percent: 100.0, ..UpdateStatus::new("launching", format!("Opening installer {version}…")) });
        Ok(Some(launch(&path)))
    }

    fn download(&self, url: &str, path: &Path, digest: &str, size: u64, version: &Version, report: &dyn Fn(UpdateStatus)) -> Result<()> {
        let folder = path.parent().context("The update folder is invalid.")?;
        fs::create_dir_all(folder)?;
        let temporary = folder.join(format!("{}.exe", std::process::id()));
        let result = (|| -> Result<()> {
            report(UpdateStatus::new("downloading", format!("Downloading installer {version}…")));
            let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(120)).build();
            let response = agent.get(url).call()?;
            if !response.get_url().starts_with("https://") && url.starts_with("https://") { bail!("The installer download needs a secure connection."); }
            if response.header("Content-Length").and_then(|length| length.parse::<u64>().ok()).is_some_and(|length| length != size) {
                bail!("The installer download size is incorrect.");
            }
            let mut reader = response.into_reader();
            let mut file = fs::File::create(&temporary)?;
            let mut buffer = vec![0u8; 64 * 1024];
            let mut received = 0u64;
            loop {
                if self.cancelled.load(Ordering::SeqCst) { bail!("The installer window was closed."); }
                let count = reader.read(&mut buffer)?;
                if count == 0 { break; }
                received += count as u64;
                if received > size { bail!("The installer download is larger than expected."); }
                file.write_all(&buffer[..count])?;
                report(UpdateStatus { percent: received as f64 * 100.0 / size as f64, ..UpdateStatus::new("downloading", format!("Downloading installer {version}…")) });
            }
            file.sync_all()?;
            drop(file);
            if !is_valid(&temporary, digest, size, version) { bail!("The installer download is incomplete or damaged."); }
            fs::rename(&temporary, path)?;
            Ok(())
        })();
        let _ = fs::remove_file(&temporary);
        result
    }
}

/// True when `path` has the expected size, digest, product name and version.
pub fn is_valid(path: &Path, digest: &str, size: u64, version: &Version) -> bool {
    if fs::metadata(path).map(|meta| meta.len()) .ok() != Some(size) { return false; }
    if !sha256_file(path).is_ok_and(|actual| actual.eq_ignore_ascii_case(digest)) { return false; }
    file_version(path).is_some_and(|(product, found)| product == PRODUCT_NAME && found.major() == version.major()
        && found.minor() == version.minor() && found.patch() == version.patch())
}

/// The product name and file version from a Windows executable's resources.
pub fn file_version(path: &Path) -> Option<(String, Version)> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, VS_FIXEDFILEINFO};
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let size = unsafe { GetFileVersionInfoSizeW(wide.as_ptr(), std::ptr::null_mut()) };
    if size == 0 { return None; }
    let mut data = vec![0u8; size as usize];
    if unsafe { GetFileVersionInfoW(wide.as_ptr(), 0, size, data.as_mut_ptr().cast()) } == 0 { return None; }
    let query = |key: &str| -> Option<(*const u8, u32)> {
        let key: Vec<u16> = key.encode_utf16().chain([0]).collect();
        let mut pointer = std::ptr::null_mut();
        let mut length = 0u32;
        let ok = unsafe { VerQueryValueW(data.as_ptr().cast(), key.as_ptr(), &mut pointer, &mut length) };
        (ok != 0 && !pointer.is_null()).then_some((pointer as *const u8, length))
    };
    let (fixed, _) = query("\\")?;
    let fixed = unsafe { &*(fixed as *const VS_FIXEDFILEINFO) };
    let version = Version::parse(&format!("{}.{}.{}", fixed.dwFileVersionMS >> 16, fixed.dwFileVersionMS & 0xffff, fixed.dwFileVersionLS >> 16))?;
    let (translation, length) = query("\\VarFileInfo\\Translation")?;
    if length < 4 { return None; }
    let language = unsafe { std::ptr::read_unaligned(translation as *const u16) };
    let code_page = unsafe { std::ptr::read_unaligned(translation.add(2) as *const u16) };
    let (name, length) = query(&format!("\\StringFileInfo\\{language:04x}{code_page:04x}\\ProductName"))?;
    let units = unsafe { std::slice::from_raw_parts(name as *const u16, length as usize) };
    let product = String::from_utf16_lossy(units).trim_end_matches('\0').to_string();
    Some((product, version))
}

/// Starts the downloaded installer and waits until it signals that its window
/// is ready. A new installer that does not answer in time is stopped again.
pub fn launch(path: &Path, cancelled: &AtomicBool) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
    let name = format!("{READY_EVENT_PREFIX}{:032x}", random());
    let wide: Vec<u16> = std::ffi::OsStr::new(&name).encode_wide().chain([0]).collect();
    let event = unsafe { CreateEventW(std::ptr::null(), 1, 0, wide.as_ptr()) };
    if event.is_null() { return false; }
    let started = std::process::Command::new(path)
        .args(["--skip-installer-update", "--installer-update-ready", &name])
        .current_dir(path.parent().unwrap_or(Path::new(".")))
        .env("DOTNET_DISABLE_GUI_ERRORS", "1")
        .spawn();
    let mut child = match started { Ok(child) => child, Err(_) => { unsafe { CloseHandle(event); } return false; } };
    let mut ready = false;
    for _ in 0..80 {
        if cancelled.load(Ordering::SeqCst) { break; }
        if unsafe { WaitForSingleObject(event, 250) } == WAIT_OBJECT_0 { ready = true; break; }
        if child.try_wait().ok().flatten().is_some() { break; }
    }
    unsafe { CloseHandle(event); }
    if !ready && child.try_wait().ok().flatten().is_none() { let _ = child.kill(); }
    ready && child.try_wait().ok().flatten().is_none()
}

/// Sets the ready event an older installer created, if `name` is one of ours.
pub fn signal_ready(name: &str) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenEventW, SetEvent, EVENT_MODIFY_STATE};
    if !name.starts_with(READY_EVENT_PREFIX) { return; }
    let wide: Vec<u16> = std::ffi::OsStr::new(name).encode_wide().chain([0]).collect();
    let event = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, wide.as_ptr()) };
    if event.is_null() { return; }
    unsafe { SetEvent(event); CloseHandle(event); }
}

fn random() -> u128 {
    use std::hash::{BuildHasher, Hasher};
    let mut value = 0u128;
    for _ in 0..2 {
        let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
        hasher.write_u128(value ^ std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0));
        value = value << 64 | u128::from(hasher.finish());
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_version_resource_of_windows_programs() {
        let system = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        let (product, version) = file_version(&Path::new(&system).join("System32").join("kernel32.dll")).unwrap();
        assert!(product.contains("Windows"), "{product}");
        assert!(version.major() >= 6);
        assert!(!is_valid(&Path::new(&system).join("System32").join("kernel32.dll"), &"0".repeat(64), 1, &version));
    }

    #[test]
    fn ignores_events_that_are_not_ours() {
        signal_ready("Global\\Something");
        signal_ready(&format!("{READY_EVENT_PREFIX}missing"));
    }
}

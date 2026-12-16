/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Finds Discord installations and tells Moggcord apart from other mods.

use crate::fsutil::{absolute, canonical, file_size, is_dir, is_file, same_path};
use crate::loader::is_moggcord_package;
use crate::version::Version;
use anyhow::{anyhow, bail, Result};
use regex::Regex;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// One Discord installation, as the installer window shows it.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Target {
    /// `Discord`, `Discord PTB`, `Discord Canary` or `Discord Dev`.
    pub name: String,
    /// What the window passes back: the `resources` folder on Windows,
    /// `Discord.app` or the install folder on macOS and Linux.
    pub path: PathBuf,
    #[serde(rename = "exePath")]
    pub exe_path: PathBuf,
    /// Discord's version folder, or `Custom`.
    pub version: String,
    /// The channel key used in `installations.json`.
    pub channel: String,
    /// The folder with `app.asar`.
    pub resources: PathBuf,
    pub installed: bool,
    #[serde(rename = "otherMod")]
    pub other_mod: bool,
    /// Kept for the window, which shows a Discord icon when this is set.
    pub icon: Option<String>,
}

/// Discord's executables on Windows, stable first.
pub const WINDOWS_EXECUTABLES: [&str; 4] = ["Discord.exe", "DiscordPTB.exe", "DiscordCanary.exe", "DiscordDevelopment.exe"];

fn has_archive(resources: &Path) -> bool {
    is_file(&resources.join("app.asar")) || is_file(&resources.join("_app.asar"))
}

fn windows_name(executable: &str) -> &'static str {
    match executable.to_ascii_lowercase().as_str() {
        "discordptb" => "Discord PTB",
        "discordcanary" => "Discord Canary",
        "discorddevelopment" => "Discord Dev",
        _ => "Discord",
    }
}

fn channel_of(name: &str) -> &'static str {
    match name {
        "Discord PTB" => "ptb",
        "Discord Canary" => "canary",
        "Discord Dev" | "Discord Development" => "development",
        _ => "stable",
    }
}

/// The Discord executable in `directory`, if any.
pub fn find_windows_executable(directory: &Path) -> Option<PathBuf> {
    WINDOWS_EXECUTABLES.iter().map(|name| directory.join(name)).find(|path| is_file(path))
}

fn app_version(folder: &Path) -> Option<Version> {
    folder.file_name()?.to_str()?.strip_prefix("app-").and_then(Version::parse)
}

/// The channel folder for an `app-x.y.z` folder, or the folder itself for a custom layout.
pub fn channel_root(app_dir: &Path) -> PathBuf {
    if app_version(app_dir).is_some() { app_dir.parent().map(Path::to_path_buf).unwrap_or_else(|| app_dir.to_path_buf()) } else { app_dir.to_path_buf() }
}

/// Resolves what a user typed or picked on Windows: a channel folder, an
/// `app-…` folder, its `resources` folder or a Discord executable.
pub fn resolve_windows(input: &str) -> Result<Target> {
    let trimmed = input.trim().trim_matches('"');
    if trimmed.is_empty() { bail!("Enter a Discord folder or the path to Discord.exe."); }
    let selected = absolute(Path::new(trimmed));
    let selected_file = is_file(&selected);
    let file_name = selected.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
    let selected_exe = if selected_file {
        let known = WINDOWS_EXECUTABLES.iter().find(|name| name.eq_ignore_ascii_case(&file_name))
            .ok_or_else(|| anyhow!("Choose a Discord executable or its installation folder."))?;
        Some(selected.with_file_name(known))
    } else { None };
    let mut directory = if selected_file { selected.parent().map(Path::to_path_buf).unwrap_or_default() } else { selected.clone() };
    if !is_dir(&directory) { bail!("That folder does not exist. Check the path and try again."); }
    if directory.file_name().is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case("resources")) {
        directory = directory.parent().map(Path::to_path_buf).unwrap_or(directory);
    }
    let mut versions: Vec<(Version, PathBuf)> = fs::read_dir(&directory).map(|entries| entries.flatten()
        .map(|entry| entry.path())
        .filter(|path| is_dir(path))
        .filter_map(|path| app_version(&path).map(|version| (version, path)))
        .collect()).unwrap_or_default();
    versions.sort_by(|left, right| right.0.cmp(&left.0));
    let candidates = std::iter::once(directory.clone()).chain(versions.into_iter().map(|(_, path)| path));
    for app_dir in candidates {
        let Some(executable) = selected_exe.clone().or_else(|| find_windows_executable(&app_dir)) else { continue };
        let resources = app_dir.join("resources");
        if !executable.parent().is_some_and(|parent| same_path(parent, &app_dir)) || !is_dir(&resources) || !has_archive(&resources) { continue; }
        let stem = executable.file_stem().map(|stem| stem.to_string_lossy().to_string()).unwrap_or_default();
        let name = windows_name(&stem).to_string();
        let version = app_dir.file_name().and_then(|name| name.to_str()).and_then(|name| name.strip_prefix("app-"))
            .map(str::to_string).unwrap_or_else(|| "Custom".into());
        let installed = is_injected_windows(&resources);
        let other_mod = !installed && is_third_party_mod_windows(&resources);
        return Ok(Target { channel: channel_of(&name).into(), name, path: resources.clone(), exe_path: executable, version, resources, installed, other_mod, icon: None });
    }
    bail!("No Discord installation was found there. Choose the Discord folder, an app folder, its resources folder or Discord.exe.")
}

/// Discord installations in `%LOCALAPPDATA%`.
pub fn detect_windows(local_app_data: &Path) -> Vec<Target> {
    ["Discord", "DiscordPTB", "DiscordCanary", "DiscordDevelopment"].iter()
        .map(|channel| local_app_data.join(channel))
        .filter(|directory| is_dir(directory))
        .filter_map(|directory| match resolve_windows(&directory.to_string_lossy()) {
            Ok(target) => Some(target),
            Err(error) => { crate::log::write(error.to_string()); None }
        })
        .collect()
}

/// True when Moggcord's loader is in `resources/app`.
pub fn is_injected_windows(resources: &Path) -> bool {
    is_moggcord_package(&resources.join("app").join("package.json"))
}

/// True when Vencord, Equicord or OpenAsar patched this Discord.
pub fn is_third_party_mod_windows(resources: &Path) -> bool {
    let mut content = fs::read_to_string(resources.join("app").join("package.json")).unwrap_or_default();
    let archive = resources.join("app.asar");
    if file_size(&archive) > 0 && file_size(&archive) < 2_000_000 {
        content.push_str(&String::from_utf8_lossy(&fs::read(&archive).unwrap_or_default()));
    }
    let content = content.to_lowercase();
    ["vencord", "equicord", "openasar"].iter().any(|name| content.contains(name))
}

/// Other `app-…` versions in the same channel that still have Discord files.
pub fn sibling_resources(resources: &Path) -> Vec<PathBuf> {
    let app_dir = absolute(resources).parent().map(Path::to_path_buf).unwrap_or_default();
    let root = channel_root(&app_dir);
    if same_path(&root, &app_dir) { return Vec::new(); }
    let mut found: Vec<PathBuf> = fs::read_dir(&root).map(|entries| entries.flatten()
        .map(|entry| entry.path())
        .filter(|path| is_dir(path) && app_version(path).is_some() && !same_path(path, &app_dir) && find_windows_executable(path).is_some())
        .map(|path| path.join("resources"))
        .filter(|resources| has_archive(resources))
        .collect()).unwrap_or_default();
    found.sort();
    found
}

fn unix_executable_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r"(?i)^discord(?:[ -]?(?:canary|ptb|development))?$").unwrap())
}

fn patcher_strings() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r#""(?:[^"\\]|\\.)*patcher\.js""#).unwrap())
}

/// The loader Discord runs on macOS and Linux, from `app/index.js` or `app.asar`.
pub fn loader_source(resources: &Path) -> String {
    if let Ok(text) = fs::read_to_string(resources.join("app").join("index.js")) { return text; }
    crate::asar::read_file(&resources.join("app.asar"), "index.js").map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default()
}

/// The Moggcord `patcher.js` the loader points at, if Moggcord is installed.
pub fn installed_patcher(resources: &Path) -> Option<PathBuf> {
    let source = loader_source(resources);
    let moggcord_build = Regex::new(r"(?i)[\\/]Moggcord[\\/]dist[\\/]desktop[\\/]patcher\.js$").unwrap();
    for found in patcher_strings().find_iter(&source) {
        let Ok(file) = serde_json::from_str::<String>(found.as_str()) else { continue };
        let path = PathBuf::from(&file);
        if fs::read_to_string(&path).map(|text| text.starts_with("// Moggcord ")).unwrap_or(false) {
            return canonical(&path).ok().or(Some(path));
        }
        if moggcord_build.is_match(&file) { return Some(absolute(&path)); }
    }
    None
}

/// Resolves a Discord installation on macOS (`os == "macos"`) or Linux.
pub fn resolve_unix(input: &str, os: &str) -> Result<Target> {
    if input.is_empty() || input.chars().any(|char| char.is_control()) { bail!("Choose a valid Discord path."); }
    let mut root = canonical(Path::new(input)).map_err(|_| anyhow!("That folder does not exist. Check the path and try again."))?;
    if !is_dir(&root) { root = root.parent().map(Path::to_path_buf).unwrap_or(root); }
    if os == "macos" {
        while !root.to_string_lossy().ends_with(".app") {
            match root.parent() { Some(parent) => root = parent.to_path_buf(), None => break }
        }
        if !root.to_string_lossy().ends_with(".app") { bail!("Choose Discord.app, Discord PTB.app or Discord Canary.app."); }
    } else {
        if root.file_name().is_some_and(|name| name == "resources") { root = root.parent().map(Path::to_path_buf).unwrap_or(root); }
        let text = root.to_string_lossy().replace('\\', "/");
        if text.split('/').any(|part| matches!(part, "snap" | "flatpak" | ".var")) {
            bail!("Use Discord's official DEB or tar.gz installation. Flatpak and Snap are not supported by this installer.");
        }
    }
    let resources = if os == "macos" { root.join("Contents").join("Resources") } else { root.join("resources") };
    let binary_dir = if os == "macos" { root.join("Contents").join("MacOS") } else { root.clone() };
    let executable = fs::read_dir(&binary_dir).ok().and_then(|entries| entries.flatten().map(|entry| entry.path())
        .find(|path| is_file(path) && path.file_name().is_some_and(|name| unix_executable_pattern().is_match(&name.to_string_lossy()))));
    let Some(executable) = executable.filter(|_| is_file(&resources.join("app.asar"))) else {
        bail!("This folder does not contain a Discord desktop installation.");
    };
    // A loader archive from any known mod still marks a real Discord.
    let original = if is_file(&resources.join("_app.asar")) { resources.join("_app.asar") } else { resources.join("app.asar") };
    let package: serde_json::Value = crate::asar::read_file(&original, "package.json").ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .or_else(|| crate::asar::read_file(&resources.join("app.asar"), "package.json").ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()))
        .ok_or_else(|| anyhow!("Discord's app.asar could not be read. Repair Discord before installing Moggcord."))?;
    let known = Regex::new(r"(?i)^(?:discord(?:[- ]?(?:canary|ptb|development))?|vencord|equicord|moggcord|betterdiscord|openasar)$").unwrap();
    if !package.get("name").and_then(|name| name.as_str()).is_some_and(|name| known.is_match(name)) {
        bail!("Discord's app.asar could not be read. Repair Discord before installing Moggcord.");
    }
    let lower = root.to_string_lossy().to_lowercase();
    let channel = if lower.contains("canary") { "canary" } else if lower.contains("ptb") { "ptb" } else if lower.contains("development") { "development" } else { "stable" };
    let name = match channel { "ptb" => "Discord PTB", "canary" => "Discord Canary", "development" => "Discord Development", _ => "Discord" };
    let installed = installed_patcher(&resources).is_some();
    let other_mod = !installed && (is_file(&resources.join("_app.asar"))
        || Regex::new(r"(?i)vencord|equicord|betterdiscord|openasar").unwrap().is_match(&loader_source(&resources)));
    Ok(Target { name: name.into(), path: root, exe_path: executable, version: "Custom".into(), channel: channel.into(), resources, installed, other_mod, icon: None })
}

/// Discord installations in the usual macOS or Linux places and the ones
/// Moggcord patched before, listed in `installations.json`.
pub fn detect_unix(os: &str, home: &Path, data_dir: &Path) -> Vec<Target> {
    let names = ["Discord", "Discord PTB", "Discord Canary", "Discord Development"];
    let mut roots: Vec<PathBuf> = if os == "macos" {
        [PathBuf::from("/Applications"), home.join("Applications")].iter()
            .flat_map(|base| names.iter().map(move |name| base.join(format!("{name}.app")))).collect()
    } else {
        ["/usr/share/discord", "/usr/share/discord-canary", "/usr/share/discord-ptb", "/opt/discord", "/opt/discord-canary", "/opt/Discord", "/usr/lib/discord"]
            .iter().map(PathBuf::from).chain([home.join("Discord"), home.join(".local/share/discord")]).collect()
    };
    if let Ok(text) = fs::read_to_string(data_dir.join("installations.json")) {
        match serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&text) {
            Ok(saved) => roots.extend(saved.values().filter_map(|value| value.as_str()).map(PathBuf::from)),
            Err(error) => crate::log::write(format!("Saved Discord paths could not be read: {error}")),
        }
    }
    let mut found: Vec<Target> = Vec::new();
    for root in roots {
        let Ok(target) = resolve_unix(&root.to_string_lossy(), os) else { continue };
        if !found.iter().any(|known| known.path == target.path) { found.push(target); }
    }
    found
}

/// Resolves a path for the installer of this computer.
pub fn resolve(input: &str) -> Result<Target> {
    if cfg!(windows) { resolve_windows(input) } else { resolve_unix(input, std::env::consts::OS) }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A Windows channel folder with one or more `app-…` versions.
    pub fn windows_channel(root: &Path, executable: &str, versions: &[&str]) -> Vec<PathBuf> {
        fs::write(root.join("Update.exe"), "update").ok();
        versions.iter().map(|version| {
            let app = root.join(format!("app-{version}"));
            let resources = app.join("resources");
            fs::create_dir_all(&resources).unwrap();
            fs::write(app.join(executable), "exe").unwrap();
            fs::write(resources.join("app.asar"), vec![0u8; 2_500_000]).unwrap();
            resources
        }).collect()
    }

    #[test]
    fn resolves_every_windows_entry_point_to_the_newest_version() {
        let dir = tempfile::tempdir().unwrap();
        let channel = dir.path().join("Custom Canary");
        fs::create_dir_all(&channel).unwrap();
        let resources = windows_channel(&channel, "DiscordCanary.exe", &["1.0.99", "1.0.100"]);
        let latest = &resources[1];
        let app = latest.parent().unwrap();
        for input in [channel.clone(), app.to_path_buf(), latest.clone(), app.join("DiscordCanary.exe")] {
            let quoted = format!("\"{}\"", input.display());
            let target = resolve_windows(&quoted).unwrap();
            assert!(same_path(&target.path, latest), "{input:?}");
            assert_eq!(target.name, "Discord Canary");
            assert_eq!(target.version, "1.0.100");
        }
        assert!(resolve_windows(&dir.path().to_string_lossy()).is_err());
        assert!(resolve_windows("").is_err());
        assert_eq!(sibling_resources(latest).len(), 1);
    }

    #[test]
    fn tells_moggcord_apart_from_other_mods_on_windows() {
        let dir = tempfile::tempdir().unwrap();
        let resources = dir.path().to_path_buf();
        fs::create_dir_all(resources.join("app")).unwrap();
        fs::write(resources.join("app").join("package.json"), r#"{"name":"vencord","description":"works with moggcord"}"#).unwrap();
        assert!(!is_injected_windows(&resources));
        assert!(is_third_party_mod_windows(&resources));
        fs::remove_dir_all(resources.join("app")).unwrap();
        fs::write(resources.join("app.asar"), "require('C:/Vencord/patcher.js')").unwrap();
        assert!(is_third_party_mod_windows(&resources));
        fs::create_dir_all(resources.join("app")).unwrap();
        fs::write(resources.join("app").join("package.json"), "{broken").unwrap();
        assert!(!is_injected_windows(&resources));
    }

    /// A Linux Discord folder with a real-looking `app.asar`.
    pub fn unix_discord(root: &Path) -> PathBuf {
        let resources = root.join("resources");
        fs::create_dir_all(&resources).unwrap();
        fs::write(root.join("Discord"), "binary").unwrap();
        let padding = vec![0u8; 1_100_000];
        crate::asar::write(&resources.join("app.asar"), &[("index.js", b"module.exports = {};"), ("package.json", br#"{"name":"discord","main":"index.js"}"#), ("padding.bin", &padding)]).unwrap();
        resources
    }

    #[test]
    fn resolves_linux_folders_and_rejects_sandboxed_ones() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Discord");
        let resources = unix_discord(&root);
        let target = resolve_unix(&resources.to_string_lossy(), "linux").unwrap();
        assert!(same_path(&target.path, &canonical(&root).unwrap()));
        assert_eq!(target.channel, "stable");
        assert!(!target.installed && !target.other_mod);

        let flatpak = dir.path().join("flatpak").join("Discord");
        unix_discord(&flatpak);
        assert!(resolve_unix(&flatpak.to_string_lossy(), "linux").unwrap_err().to_string().contains("Flatpak"));
    }

    #[test]
    fn resolves_mac_bundles_from_inside() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("Discord Canary.app");
        let resources = bundle.join("Contents").join("Resources");
        fs::create_dir_all(bundle.join("Contents").join("MacOS")).unwrap();
        fs::write(bundle.join("Contents").join("MacOS").join("Discord Canary"), "binary").unwrap();
        fs::create_dir_all(&resources).unwrap();
        crate::asar::write(&resources.join("app.asar"), &[("package.json", br#"{"name":"discord-canary"}"#)]).unwrap();
        let target = resolve_unix(&resources.to_string_lossy(), "macos").unwrap();
        assert_eq!(target.name, "Discord Canary");
        assert!(target.path.to_string_lossy().ends_with("Discord Canary.app"));
        assert!(resolve_unix(&dir.path().to_string_lossy(), "macos").is_err());
    }
}

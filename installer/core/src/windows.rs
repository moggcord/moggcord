/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Installs Moggcord into Discord on Windows: Discord's `app.asar` becomes
//! `_app.asar`, and a loader in `resources/app` and `app.asar` starts Moggcord.
//! The file changes are platform independent so every runner can test them.

use crate::discord::{find_windows_executable, is_injected_windows, is_third_party_mod_windows, sibling_resources, channel_root};
use crate::fsutil::{absolute, copy_dir, file_size, is_dir, is_file, remove_dir_if_exists, remove_file_if_exists};
use crate::job::{Action, Operator, Outcome};
use crate::loader::{self, is_moggcord_package};
use crate::paths::Paths;
use crate::{dist, log, Progress};
use anyhow::{bail, Context, Result};
use regex::Regex;
use std::fs;
use std::path::{Path, PathBuf};

/// Discord's archive is far larger than any mod's loader.
const STOCK_ARCHIVE_BYTES: u64 = 1_000_000;
const LOADER_ARCHIVE_BYTES: u64 = 2_000_000;
/// Helpers Moggcord places next to Discord.
const HELPERS: [&str; 6] = ["ffmpeg.exe", "node.exe", "yt-dlp.exe", "mac", "multi-instance-icons", "ghost-server"];

/// Closes and starts Discord. Tests replace it.
pub trait DiscordControl: Send + Sync {
    /// Closes every program of the channel that `resources` belongs to.
    fn close(&self, resources: &Path) -> Result<()>;
    /// Starts Discord and returns the `resources` folder of the version that
    /// actually runs, or `None` when Discord did not open.
    fn start(&self, resources: &Path) -> Option<PathBuf>;
}

/// The Windows installer's operations.
pub struct WindowsOperator<C: DiscordControl> {
    pub paths: Paths,
    pub source: dist::Source,
    pub control: C,
}

fn is_stock_archive(path: &Path) -> bool { file_size(path) >= STOCK_ARCHIVE_BYTES }

/// Discord's new native client lives in `phoenix-<version>` next to `app-<version>` and holds nothing a mod could change.
fn is_phoenix(version_folder: &Path) -> bool {
    version_folder.file_name().is_some_and(|name| name.to_string_lossy().to_ascii_lowercase().starts_with("phoenix-"))
}

fn has_archive(resources: &Path) -> bool {
    is_file(&resources.join("app.asar")) || is_file(&resources.join("_app.asar"))
}

impl<C: DiscordControl + 'static> Operator for WindowsOperator<C> {
    fn run(&self, action: Action, path: &str, replace_other_mod: bool, progress: &dyn Progress) -> Result<Outcome> {
        let resources = absolute(Path::new(path.trim()));
        let named_resources = resources.file_name().is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case("resources"));
        if !is_dir(&resources) || !named_resources || !has_archive(&resources) {
            bail!("Choose the resources folder of a Discord installation.");
        }
        let installed = is_injected_windows(&resources);
        if action == Action::Install && installed { return Ok(Outcome::done("alreadyInstalled")); }
        if action != Action::Install && !installed {
            bail!("Moggcord is not installed here. Choose another Discord installation or use Install.");
        }
        if action == Action::Install && !replace_other_mod && is_third_party_mod_windows(&resources) {
            bail!("Another mod is installed here. Confirm that you want to replace it first.");
        }
        if resources.parent().and_then(find_windows_executable).is_none() {
            bail!("The Discord executable is missing next to this resources folder. Check the selected path.");
        }
        log::write(format!("{} started for {}", action.name(), resources.display()));
        if action == Action::Uninstall {
            let warning = self.with_discord_closed(&resources, None, progress, || uninstall(&resources, progress))?;
            return Ok(Outcome { result: "uninstalled", warning });
        }
        let dist_dir = dist::ensure(&self.paths.dist_dir, &self.source, progress)?;
        if action == Action::Install && is_injected_windows(&resources) { return Ok(Outcome::done("alreadyInstalled")); }
        let warning = self.with_discord_closed(&resources, Some(&dist_dir), progress, || {
            install(&resources, &dist_dir, progress)?;
            install_default_settings(&self.paths);
            mark_post_install_relaunch(&self.paths);
            Ok(())
        })?;
        log::write(format!("{} finished for {}", action.name(), resources.display()));
        Ok(Outcome { result: if action == Action::Repair { "repaired" } else { "installed" }, warning })
    }
}

impl<C: DiscordControl> WindowsOperator<C> {
    /// Runs `change` while Discord is closed and starts Discord again. When
    /// installing from `installing` (the build folder) and Discord starts from another version than the patched one, Moggcord is
    /// added there too, unless it is Discord's new client. A failed change leaves a Discord that still starts.
    fn with_discord_closed(&self, resources: &Path, installing: Option<&Path>, progress: &dyn Progress, change: impl FnOnce() -> Result<()>) -> Result<Option<String>> {
        progress.report(90.0, "Closing Discord...", None);
        self.control.close(resources)?;
        let mut failure = change().err();
        if let Some(error) = &failure {
            log::write(format!("The change failed, restoring a startable Discord: {error:#}"));
            restore_startable(resources);
        }
        progress.report(97.0, "Starting Discord...", None);
        let mut running = self.control.start(resources);
        let phoenix = running.as_deref().and_then(Path::parent).is_some_and(is_phoenix);
        if let (None, Some(dist_dir)) = (&failure, installing) {
            if let Some(started) = running.clone().filter(|started| !phoenix && !is_moggcord_package(&started.join("app").join("package.json"))) {
                log::write(format!("Discord started from a version without Moggcord: {}", started.display()));
                progress.report(98.0, "Adding Moggcord to the Discord version that started...", None);
                self.control.close(resources)?;
                if let Err(error) = inject_into(&started, dist_dir, progress) {
                    log::write(format!("Installing into the started version failed: {error:#}"));
                    restore_startable(&started);
                    failure = Some(error);
                }
                running = self.control.start(resources);
            }
        }
        if let Some(error) = failure {
            let suffix = if running.is_some() { " Discord was restored and started again." } else { " Discord was restored." };
            bail!("{error}{suffix}");
        }
        progress.report(100.0, "Done", None);
        if phoenix && installing.is_some() {
            return Ok(Some("Discord opened its new version, which Moggcord can’t change yet. Switch back to the previous version in Discord’s settings, then start Discord again.".to_string()));
        }
        Ok(running.is_none().then(|| "Discord didn’t open by itself. Start it from the Start menu or the taskbar.".to_string()))
    }
}

/// Adds Moggcord to `resources` and to the other versions of the same channel,
/// so a Discord update that starts an older folder still loads Moggcord.
pub fn install(resources: &Path, dist_dir: &Path, progress: &dyn Progress) -> Result<()> {
    inject_into(resources, dist_dir, progress)?;
    for sibling in sibling_resources(resources) {
        if !is_injected_windows(&sibling) && is_third_party_mod_windows(&sibling) {
            log::write(format!("Skipped another Discord version with a different mod: {}", sibling.display()));
            continue;
        }
        if let Err(error) = inject_into(&sibling, dist_dir, progress) {
            log::write(format!("Could not add Moggcord to {}: {error:#}", sibling.display()));
            restore_startable(&sibling);
        }
    }
    Ok(())
}

/// Removes Moggcord from `resources` and the other versions of the channel.
pub fn uninstall(resources: &Path, progress: &dyn Progress) -> Result<()> {
    uninject_from(resources, progress)?;
    for sibling in sibling_resources(resources).into_iter().filter(|sibling| is_injected_windows(sibling)) {
        if let Err(error) = uninject_from(&sibling, progress) {
            log::write(format!("Could not remove Moggcord from {}: {error:#}", sibling.display()));
            restore_startable(&sibling);
        }
    }
    Ok(())
}

/// Puts the loader into one `resources` folder.
pub fn inject_into(resources: &Path, dist_dir: &Path, progress: &dyn Progress) -> Result<()> {
    let app_dir = resources.join("app");
    let backup = resources.join("_app.asar");
    let archive = resources.join("app.asar");
    log::write(format!("Adding Moggcord to {}", resources.display()));
    progress.report(91.0, "Removing previous mod injection (Vencord / Equicord / OpenAsar)...", None);
    remove_dir_if_exists(&app_dir)?;
    if is_file(&archive) && file_size(&archive) < LOADER_ARCHIVE_BYTES { fs::remove_file(&archive)?; }
    // Other mods keep Discord's archive under one of these names.
    for name in ["_app.asar", "original_app.asar", "app.asar.bak"] {
        let candidate = resources.join(name);
        if file_size(&candidate) > LOADER_ARCHIVE_BYTES {
            if file_size(&archive) < LOADER_ARCHIVE_BYTES {
                remove_file_if_exists(&archive)?;
                fs::copy(&candidate, &archive)?;
            }
            break;
        }
    }
    clean_module_patches(resources);
    progress.report(92.0, "Configuring Moggcord loader...", None);
    if !is_file(&archive) && !is_file(&backup) {
        bail!("Critical error: no valid app.asar found. Please reinstall Discord from discord.com/download and try again.");
    }
    if is_file(&archive) {
        remove_file_if_exists(&backup)?;
        fs::rename(&archive, &backup).context("Discord's app.asar could not be moved aside")?;
    }
    progress.report(94.0, "Writing the Moggcord loader...", None);
    loader::write_folder(&app_dir, dist_dir)?;
    loader::write_archive(&archive, dist_dir)?;
    copy_helpers(resources, dist_dir, progress);
    let mut missing = Vec::new();
    if !is_file(&app_dir.join("index.js")) || !is_moggcord_package(&app_dir.join("package.json")) { missing.push("the Moggcord loader"); }
    if !is_stock_archive(&backup) { missing.push("Discord's original app.asar"); }
    if !is_file(&dist_dir.join("patcher.js")) { missing.push("the Moggcord files"); }
    if !missing.is_empty() { bail!("Setup could not verify {}.", missing.join(" and ")); }
    log::write(format!("Moggcord is in place in {}", resources.display()));
    Ok(())
}

/// Takes the loader out of one `resources` folder and restores Discord's archive.
pub fn uninject_from(resources: &Path, progress: &dyn Progress) -> Result<()> {
    let app_dir = resources.join("app");
    let backup = resources.join("_app.asar");
    let archive = resources.join("app.asar");
    log::write(format!("Removing Moggcord from {}", resources.display()));
    progress.report(92.0, "Removing injected folder...", None);
    if is_moggcord_package(&app_dir.join("package.json")) { remove_dir_if_exists(&app_dir)?; }
    progress.report(94.0, "Restoring original files...", None);
    if is_file(&archive) && file_size(&archive) < STOCK_ARCHIVE_BYTES { fs::remove_file(&archive)?; }
    if is_file(&backup) {
        // A full app.asar means Discord updated itself; the backup is then outdated.
        if is_file(&archive) { fs::remove_file(&backup)?; } else { fs::rename(&backup, &archive)?; }
    }
    progress.report(95.0, "Cleaning up assets...", None);
    let app_base = resources.parent().unwrap_or(resources);
    let build_info = resources.join("build_info.json");
    if let Ok(text) = fs::read_to_string(&build_info) {
        if text.contains("\"localModulesRoot\"") {
            let cleaned = Regex::new(r#",\s*"localModulesRoot"\s*:\s*"modules"\s*"#).unwrap().replace_all(&text, "");
            let _ = fs::write(&build_info, cleaned.as_bytes());
        }
    }
    // Discord ships its own ffmpeg.dll; only Moggcord's own helpers go.
    for name in ["node.exe", "yt-dlp.exe", "ffmpeg.exe"] { let _ = remove_file_if_exists(&app_base.join(name)); }
    for name in ["mac", "multi-instance-icons", "ghost-server"] { let _ = remove_dir_if_exists(&app_base.join(name)); }
    Ok(())
}

/// After a failure, leaves Discord's own files so that Discord starts.
pub fn restore_startable(resources: &Path) {
    let app_dir = resources.join("app");
    let backup = resources.join("_app.asar");
    let archive = resources.join("app.asar");
    if is_file(&app_dir.join("index.js")) && is_moggcord_package(&app_dir.join("package.json")) && is_stock_archive(&backup) { return; }
    let result = (|| -> std::io::Result<()> {
        remove_dir_if_exists(&app_dir)?;
        if !is_stock_archive(&archive) && is_stock_archive(&backup) {
            remove_file_if_exists(&archive)?;
            fs::rename(&backup, &archive)?;
        }
        Ok(())
    })();
    match result {
        Ok(()) => log::write(format!("Restored Discord's original files in {}", resources.display())),
        Err(error) => log::write(format!("Could not restore {}: {error}", resources.display())),
    }
}

/// Undoes Vencord and Equicord changes to Discord's desktop core module.
pub fn clean_module_patches(resources: &Path) {
    let app_base = resources.parent().unwrap_or(resources);
    for modules in [app_base.join("modules"), resources.join("modules")] {
        let Ok(entries) = fs::read_dir(&modules) else { continue };
        for entry in entries.flatten() {
            if !entry.file_name().to_string_lossy().starts_with("discord_desktop_core") { continue; }
            let core = entry.path().join("discord_desktop_core");
            if !is_dir(&core) { continue; }
            let patched_files = [core.join("index.js"), core.join("app").join("app_bootstrap").join("splashScreen.js"), core.join("app").join("app_bootstrap").join("index.js")];
            for (index, file) in patched_files.iter().enumerate() {
                let Ok(content) = fs::read_to_string(file) else { continue };
                let lower = content.to_lowercase();
                let patched = lower.contains("vencord") || lower.contains("equicord") || content.contains("VencordNative") || content.contains("equilotl");
                if !patched { continue; }
                let restored = [".orig", ".bak", ".vanilla"].iter().any(|extension| {
                    let mut backup = file.as_os_str().to_owned();
                    backup.push(extension);
                    let backup = PathBuf::from(backup);
                    is_file(&backup) && fs::copy(&backup, file).is_ok() && fs::remove_file(&backup).is_ok()
                });
                if !restored && index == 0 && is_file(&core.join("core.asar")) {
                    let _ = fs::write(file, "module.exports = require('./core.asar');");
                } else if !restored {
                    log::write(format!("Left a modified Discord file unchanged: {}", file.display()));
                }
            }
            let inner_package = core.join("app").join("package.json");
            if let Ok(text) = fs::read_to_string(&inner_package) {
                let lower = text.to_lowercase();
                if ["vencord", "equicord", "openasar"].iter().any(|name| lower.contains(name)) { let _ = remove_dir_if_exists(&core.join("app")); }
            }
        }
    }
}

/// Copies Moggcord's optional helpers next to Discord. A helper Discord holds
/// open is skipped rather than failing the installation.
fn copy_helpers(resources: &Path, dist_dir: &Path, progress: &dyn Progress) {
    progress.report(95.0, "Copying binaries...", None);
    let app_base = resources.parent().unwrap_or(resources);
    for name in HELPERS {
        let source = dist_dir.join(name);
        let result = if is_file(&source) { fs::copy(&source, app_base.join(name)).map(|_| ()) }
            else if is_dir(&source) { copy_dir(&source, &app_base.join(name)) } else { Ok(()) };
        if let Err(error) = result { log::write(format!("Skipped the optional helper {name}: {error}")); }
    }
    progress.report(98.0, "Finishing setup...", None);
}

/// Writes default settings to every folder Moggcord reads them from.
pub fn install_default_settings(paths: &Paths) {
    let roaming = paths.data_dir.parent().unwrap_or(&paths.data_dir);
    let local = paths.local_dir.parent().unwrap_or(&paths.local_dir);
    for base in [roaming, local] {
        for folder in ["Moggcord", "MoggcordData"] {
            crate::settings::install_defaults(&base.join(folder).join("settings").join("settings.json"));
        }
    }
}

/// Tells Moggcord to restart Discord once after the first start.
pub fn mark_post_install_relaunch(paths: &Paths) {
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_millis()).unwrap_or(0);
    let _ = fs::create_dir_all(&paths.local_dir);
    let _ = fs::write(paths.local_dir.join(".pending-relaunch"), stamp.to_string());
}

/// Process names of a Discord channel, including its updater and Moggcord's helpers.
const CHANNEL_PROCESSES: [&str; 10] = ["Discord", "DiscordPTB", "DiscordCanary", "DiscordDevelopment", "Update", "updater_launcher", "updater_bootstrap", "node", "ffmpeg", "yt-dlp"];

/// The real Discord control on Windows.
#[cfg(windows)]
pub struct WindowsDiscord;

#[cfg(windows)]
impl WindowsDiscord {
    fn channel_processes(root: &Path) -> Vec<crate::process::Running> {
        crate::process::find(&CHANNEL_PROCESSES).into_iter()
            .filter(|running| crate::fsutil::is_within(&running.path, root) && !crate::fsutil::same_path(&running.path, root))
            .collect()
    }

    fn wait_for(root: &Path, app_dir: &Path, name: &str, seconds: u64) -> Option<PathBuf> {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(seconds);
        while std::time::Instant::now() < until {
            for running in crate::process::find(&[name]) {
                let Some(folder) = running.path.parent() else { continue };
                if crate::fsutil::same_path(folder, app_dir) { return Some(folder.to_path_buf()); }
                let in_channel = folder.parent().is_some_and(|parent| crate::fsutil::same_path(parent, root));
                let versioned = is_phoenix(folder) || folder.file_name().is_some_and(|name| name.to_string_lossy().starts_with("app-"));
                if !crate::fsutil::same_path(root, app_dir) && in_channel && versioned { return Some(folder.to_path_buf()); }
            }
            std::thread::sleep(std::time::Duration::from_millis(300));
        }
        None
    }
}

#[cfg(windows)]
impl DiscordControl for WindowsDiscord {
    fn close(&self, resources: &Path) -> Result<()> {
        let root = channel_root(absolute(resources).parent().unwrap_or(resources));
        for _ in 0..3 {
            let running = Self::channel_processes(&root);
            if running.is_empty() { return Ok(()); }
            for process in running {
                log::write(format!("Closing {} (process {})", process.path.display(), process.pid));
                if let Err(error) = crate::process::kill(process.pid, 8000) {
                    log::write(format!("Could not close process {}: {error}", process.pid));
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(400));
        }
        let left = Self::channel_processes(&root);
        for process in &left { log::write(format!("Still running after shutdown: {} (process {})", process.path.display(), process.pid)); }
        let blocking = left.iter().find(|process| process.path.file_name().is_some_and(|name| {
            crate::discord::WINDOWS_EXECUTABLES.iter().any(|exe| exe.eq_ignore_ascii_case(&name.to_string_lossy()))
        }));
        if let Some(process) = blocking {
            let name = process.path.file_stem().map(|stem| stem.to_string_lossy().to_string()).unwrap_or_default();
            bail!("{name} could not be closed. If Discord runs as administrator, quit it from the tray icon and try again.");
        }
        Ok(())
    }

    fn start(&self, resources: &Path) -> Option<PathBuf> {
        let app_dir = absolute(resources).parent()?.to_path_buf();
        let root = channel_root(&app_dir);
        let executable = find_windows_executable(&app_dir)?;
        let process_name = executable.file_name()?.to_string_lossy().to_string();
        let stem = executable.file_stem()?.to_string_lossy().to_string();
        let mut attempts: Vec<(PathBuf, Vec<String>, PathBuf, u64)> = Vec::new();
        if !crate::fsutil::same_path(&root, &app_dir) {
            attempts.push((root.join(&process_name), vec!["--processStart".into(), process_name.clone()], root.clone(), 25));
            attempts.push((root.join("Update.exe"), vec!["--processStart".into(), process_name.clone()], root.clone(), 15));
        }
        attempts.push((executable.clone(), Vec::new(), app_dir.clone(), 15));
        for (file, arguments, directory, seconds) in attempts {
            if !is_file(&file) { continue; }
            log::write(format!("Starting Discord: {} {}", file.display(), arguments.join(" ")).trim_end().to_string());
            // An elevated installer starts Discord through Explorer so Discord runs as the user.
            let spawned = if crate::process::is_elevated() {
                std::process::Command::new("explorer.exe").arg(&file).spawn()
            } else {
                std::process::Command::new(&file).args(&arguments).current_dir(&directory).spawn()
            };
            if let Err(error) = spawned {
                log::write(format!("Discord could not be started this way: {error}"));
                continue;
            }
            if let Some(started) = Self::wait_for(&root, &app_dir, &stem, seconds) {
                log::write(format!("Discord is running from {}", started.display()));
                return Some(started.join("resources"));
            }
            log::write(format!("Discord did not open within {seconds} seconds."));
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discord::tests::windows_channel;
    use crate::job::{Job, Operator};
    use crate::LogProgress;
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    struct FakeDiscord { events: Mutex<Vec<String>>, start_from: Mutex<Option<PathBuf>> }

    impl DiscordControl for Arc<FakeDiscord> {
        fn close(&self, _: &Path) -> Result<()> { self.events.lock().unwrap().push("close".into()); Ok(()) }
        fn start(&self, resources: &Path) -> Option<PathBuf> {
            self.events.lock().unwrap().push("start".into());
            Some(self.start_from.lock().unwrap().take().unwrap_or_else(|| resources.to_path_buf()))
        }
    }

    fn snapshot(root: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        let mut files = Vec::new();
        let mut stack = vec![root.to_path_buf()];
        while let Some(dir) = stack.pop() {
            for entry in fs::read_dir(dir).unwrap().flatten() {
                if entry.file_type().unwrap().is_dir() { stack.push(entry.path()); } else { files.push((entry.path(), fs::read(entry.path()).unwrap())); }
            }
        }
        files.sort();
        files
    }

    fn operator(home: &Path, control: Arc<FakeDiscord>) -> WindowsOperator<Arc<FakeDiscord>> {
        let paths = Paths::resolve("windows", |name| Some(home.join(name).to_string_lossy().to_string()), home);
        fs::create_dir_all(&paths.local_dir).unwrap();
        // A local build next to the installer avoids network access in tests.
        let local = home.join("local-dist");
        fs::create_dir_all(&local).unwrap();
        fs::write(local.join("patcher.js"), "// Moggcord patcher").unwrap();
        fs::write(local.join("node.exe"), "Moggcord helper fixture").unwrap();
        let source = dist::Source { releases: dist::Releases { api: "http://127.0.0.1:9".into() }, version: "1.18.99".into(), bundled: &[], local_override: Some(local) };
        WindowsOperator { paths, source, control }
    }

    #[test]
    fn installs_repairs_and_uninstalls_every_version_of_a_channel() {
        let dir = tempfile::tempdir().unwrap();
        let channel = dir.path().join("Discord");
        fs::create_dir_all(&channel).unwrap();
        let versions = windows_channel(&channel, "Discord.exe", &["1.0.9272", "1.0.9273"]);
        let fake = Arc::new(FakeDiscord::default());
        let operator = Arc::new(operator(dir.path(), fake.clone()));
        let job = Job::default();
        let latest = versions[1].to_string_lossy().to_string();

        assert!(job.start(operator.clone(), "install", latest.clone(), false).started);
        let status = job.wait();
        assert_eq!((status.state, status.result.as_str()), ("done", "installed"), "{}", status.error);
        for resources in &versions {
            assert!(is_injected_windows(resources));
            assert!(file_size(&resources.join("_app.asar")) >= STOCK_ARCHIVE_BYTES);
            assert!(file_size(&resources.join("app.asar")) < LOADER_ARCHIVE_BYTES);
        }
        assert_eq!(fs::read_to_string(versions[1].parent().unwrap().join("node.exe")).unwrap(), "Moggcord helper fixture");
        assert_eq!(*fake.events.lock().unwrap(), ["close", "start"]);
        assert!(dir.path().join("LOCALAPPDATA").join("Moggcord").join(".pending-relaunch").exists());
        assert!(dir.path().join("APPDATA").join("Moggcord").join("settings").join("settings.json").exists());

        let before = snapshot(&channel);
        job.start(operator.clone(), "install", latest.clone(), false);
        assert_eq!(job.wait().result, "alreadyInstalled");
        assert_eq!(snapshot(&channel), before, "an install skip changes nothing");

        job.start(operator.clone(), "repair", latest.clone(), false);
        assert_eq!(job.wait().result, "repaired");

        job.start(operator.clone(), "uninstall", latest.clone(), false);
        let status = job.wait();
        assert_eq!(status.result, "uninstalled", "{}", status.error);
        for resources in &versions {
            assert!(!resources.join("app").exists());
            assert!(!resources.join("_app.asar").exists());
            assert!(file_size(&resources.join("app.asar")) >= STOCK_ARCHIVE_BYTES);
        }
        assert!(!versions[1].parent().unwrap().join("node.exe").exists());
    }

    #[test]
    fn refuses_to_touch_another_mod_without_confirmation() {
        let dir = tempfile::tempdir().unwrap();
        let channel = dir.path().join("Discord");
        fs::create_dir_all(&channel).unwrap();
        let resources = windows_channel(&channel, "Discord.exe", &["1.0.1"]).remove(0);
        fs::rename(resources.join("app.asar"), resources.join("_app.asar")).unwrap();
        fs::write(resources.join("app.asar"), "require(\"C:/Vencord/patcher.js\")").unwrap();
        let fake = Arc::new(FakeDiscord::default());
        let operator = operator(dir.path(), fake.clone());
        let before = snapshot(&channel);
        for action in [Action::Install, Action::Repair, Action::Uninstall] {
            assert!(operator.run(action, &resources.to_string_lossy(), false, &LogProgress).is_err());
        }
        assert_eq!(snapshot(&channel), before);
        assert!(fake.events.lock().unwrap().is_empty(), "Discord stays open when nothing changes");

        let outcome = operator.run(Action::Install, &resources.to_string_lossy(), true, &LogProgress).unwrap();
        assert_eq!(outcome.result, "installed");
        assert!(is_injected_windows(&resources));
        assert!(is_stock_archive(&resources.join("_app.asar")));
        assert!(operator.run(Action::Install, &dir.path().to_string_lossy(), true, &LogProgress).is_err(), "only a resources folder is accepted");
    }

    #[test]
    fn adds_moggcord_to_the_version_discord_actually_started() {
        let dir = tempfile::tempdir().unwrap();
        let channel = dir.path().join("Discord");
        fs::create_dir_all(&channel).unwrap();
        let versions = windows_channel(&channel, "Discord.exe", &["1.0.1"]);
        let other = dir.path().join("elsewhere").join("app-1.0.2").join("resources");
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join("app.asar"), vec![0u8; 2_500_000]).unwrap();
        let fake = Arc::new(FakeDiscord::default());
        *fake.start_from.lock().unwrap() = Some(other.clone());
        let operator = operator(dir.path(), fake.clone());
        let outcome = operator.run(Action::Install, &versions[0].to_string_lossy(), false, &LogProgress).unwrap();
        assert_eq!(outcome.result, "installed");
        assert!(is_injected_windows(&other));
        assert_eq!(*fake.events.lock().unwrap(), ["close", "start", "close", "start"]);
    }

    #[test]
    fn leaves_discords_new_client_alone_and_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let channel = dir.path().join("Discord");
        fs::create_dir_all(&channel).unwrap();
        let versions = windows_channel(&channel, "Discord.exe", &["1.0.1"]);
        let phoenix = channel.join("phoenix-2.0.1");
        fs::create_dir_all(&phoenix).unwrap();
        fs::write(phoenix.join("Discord.exe"), "native client").unwrap();
        let fake = Arc::new(FakeDiscord::default());
        *fake.start_from.lock().unwrap() = Some(phoenix.join("resources"));
        let operator = operator(dir.path(), fake.clone());
        let outcome = operator.run(Action::Install, &versions[0].to_string_lossy(), false, &LogProgress).unwrap();
        assert_eq!(outcome.result, "installed");
        assert!(outcome.warning.unwrap().contains("new version"));
        assert!(is_injected_windows(&versions[0]));
        assert!(!phoenix.join("resources").exists());
        assert_eq!(*fake.events.lock().unwrap(), ["close", "start"]);
    }

    #[test]
    fn a_failed_change_leaves_discord_startable() {
        let dir = tempfile::tempdir().unwrap();
        let resources = dir.path().join("resources");
        fs::create_dir_all(resources.join("app")).unwrap();
        fs::write(resources.join("app").join("index.js"), "half written").unwrap();
        fs::write(resources.join("_app.asar"), vec![0u8; 1_100_000]).unwrap();
        fs::write(resources.join("app.asar"), "loader").unwrap();
        restore_startable(&resources);
        assert!(!resources.join("app").exists());
        assert!(is_stock_archive(&resources.join("app.asar")));
        assert!(!resources.join("_app.asar").exists());
    }

    #[test]
    fn restores_patched_desktop_core_files() {
        let dir = tempfile::tempdir().unwrap();
        let resources = dir.path().join("app-1.0.1").join("resources");
        fs::create_dir_all(&resources).unwrap();
        let core = dir.path().join("app-1.0.1").join("modules").join("discord_desktop_core-1").join("discord_desktop_core");
        fs::create_dir_all(core.join("app")).unwrap();
        fs::write(core.join("index.js"), "require('vencord')").unwrap();
        fs::write(core.join("core.asar"), "core").unwrap();
        fs::write(core.join("app").join("package.json"), "{\"name\":\"equicord\"}").unwrap();
        clean_module_patches(&resources);
        assert_eq!(fs::read_to_string(core.join("index.js")).unwrap(), "module.exports = require('./core.asar');");
        assert!(!core.join("app").exists());
    }
}

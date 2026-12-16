/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Installs Moggcord into Discord on macOS and Linux. The installer ships the
//! verified desktop build; Discord's `app.asar` becomes `_app.asar` and a
//! loader archive takes its place. Root-owned installations are patched by
//! the `moggcord-patch` helper after the system asks for permission.

use crate::discord::{installed_patcher, resolve_unix, Target};
use crate::fsutil::{is_file, remove_dir_if_exists, remove_file_if_exists};
use crate::job::{Action, Operator, Outcome};
use crate::loader::is_moggcord_package;
use crate::paths::Paths;
use crate::{build_info, dist, log, Progress};
use anyhow::{bail, Context, Result};
use regex::Regex;
use std::fs;
use std::path::{Path, PathBuf};

/// Changes one Discord's files. This is all the privileged helper does.
pub fn patch(action: Action, resources: &Path, dist_dir: &Path) -> Result<()> {
    let archive = resources.join("app.asar");
    let original = resources.join("_app.asar");
    let app_dir = resources.join("app");
    if action == Action::Uninstall {
        if is_moggcord_package(&app_dir.join("package.json")) || installed_patcher(resources).is_some() { remove_dir_if_exists(&app_dir)?; }
        if is_file(&original) {
            remove_file_if_exists(&archive)?;
            fs::rename(&original, &archive).context("Discord's original app.asar could not be restored")?;
        }
        return Ok(());
    }
    // Electron prefers an unpacked app folder, which other mods may have left.
    remove_dir_if_exists(&app_dir)?;
    if !is_file(&original) {
        let package = crate::asar::read_file(&archive, "package.json").ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
        let discord = Regex::new(r"(?i)^discord(?:[- ]?(?:canary|ptb|development))?$").unwrap();
        if !package.as_ref().and_then(|package| package.get("name")?.as_str()).is_some_and(|name| discord.is_match(name)) {
            bail!("Discord's original app.asar is missing. Reinstall Discord, then install Moggcord again.");
        }
        fs::rename(&archive, &original).context("Discord's app.asar could not be moved aside")?;
    }
    crate::loader::write_archive(&archive, dist_dir)
}

/// Closes, starts and patches Discord. Tests replace it.
pub trait UnixControl: Send + Sync {
    fn stop(&self, target: &Target) -> Result<()>;
    fn start(&self, target: &Target) -> Result<()>;
    fn patch(&self, action: Action, target: &Target, dist_dir: &Path) -> Result<()>;
}

/// The macOS and Linux installer's operations.
pub struct UnixOperator<C: UnixControl> {
    pub paths: Paths,
    /// `macos` or `linux`.
    pub os: String,
    /// The verified build shipped with the installer.
    pub bundled: PathBuf,
    pub version: String,
    pub control: C,
}

impl<C: UnixControl + 'static> Operator for UnixOperator<C> {
    fn run(&self, action: Action, path: &str, replace_other_mod: bool, progress: &dyn Progress) -> Result<Outcome> {
        let target = resolve_unix(path, &self.os)?;
        if action == Action::Install && target.installed { return Ok(Outcome::done("alreadyInstalled")); }
        if action != Action::Install && !target.installed { bail!("Moggcord is not installed here. Choose Install first."); }
        if target.other_mod && !replace_other_mod { bail!("Confirm replacing the other client mod, or choose another Discord."); }
        if action != Action::Uninstall { build_info::verify_dir(&self.bundled, Some(&self.version))?; }
        let backup = with_suffix(&self.paths.dist_dir, ".installer-backup");
        if backup.exists() {
            bail!("An earlier setup backup needs attention. Close other installers and restore or rename the .installer-backup folder before retrying.");
        }
        log::write(format!("{} started for {}", action.name(), target.path.display()));
        let mut stopped = false;
        let result = self.change(action, &target, &backup, &mut stopped, progress);
        if result.is_err() {
            for file in build_info::BUILD_FILES.iter().chain(&["build-info.json"]) {
                if is_file(&backup.join(file)) { let _ = fs::copy(backup.join(file), self.paths.dist_dir.join(file)); }
            }
            if stopped { let _ = self.control.start(&target); }
        }
        let _ = remove_dir_if_exists(&backup);
        result.map(|()| Outcome::done(match action { Action::Install => "installed", Action::Repair => "repaired", Action::Uninstall => "uninstalled" }))
    }
}

impl<C: UnixControl> UnixOperator<C> {
    fn change(&self, action: Action, target: &Target, backup: &Path, stopped: &mut bool, progress: &dyn Progress) -> Result<()> {
        progress.report(25.0, "Closing the selected Discord…", None);
        self.control.stop(target)?;
        *stopped = true;
        if action != Action::Uninstall {
            progress.report(45.0, "Saving the verified Moggcord build…", None);
            if self.paths.dist_dir.exists() { dist::copy_tree(&self.paths.dist_dir, backup)?; }
            dist::install_bundled_folder(&self.bundled, &self.paths.dist_dir, &self.version)?;
        }
        progress.report(65.0, if action == Action::Uninstall { "Restoring the original Discord…" } else { "Installing into your selected Discord…" }, None);
        if !crate::fsutil::is_writable_dir(&target.resources) {
            progress.report(65.0, "Waiting for permission to update this Discord installation…", None);
        }
        self.control.patch(action, target, &self.paths.dist_dir)?;
        let checked = resolve_unix(&target.path.to_string_lossy(), &self.os)?;
        if checked.installed != (action != Action::Uninstall) {
            bail!("Discord did not retain the expected installation. Reopen the installer and choose Repair.");
        }
        if action != Action::Uninstall { crate::settings::install_defaults(&self.paths.data_dir.join("settings").join("settings.json")); }
        self.remember(action, target)?;
        progress.report(95.0, "Starting your selected Discord…", None);
        self.control.start(target)?;
        Ok(())
    }

    /// Keeps `installations.json` in step so the installer finds custom folders again.
    fn remember(&self, action: Action, target: &Target) -> Result<()> {
        let registry = self.paths.data_dir.join("installations.json");
        let mut saved: serde_json::Map<String, serde_json::Value> = fs::read_to_string(&registry).ok()
            .and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        if action == Action::Uninstall { saved.remove(&target.channel); } else { saved.insert(target.channel.clone(), target.path.to_string_lossy().into()); }
        fs::create_dir_all(&self.paths.data_dir)?;
        fs::write(&registry, serde_json::to_string_pretty(&saved)?)?;
        Ok(())
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut text = path.as_os_str().to_owned();
    text.push(suffix);
    PathBuf::from(text)
}

/// The real control on macOS and Linux.
#[cfg(unix)]
pub struct SystemDiscord {
    /// The `moggcord-patch` helper next to the installer.
    pub helper: PathBuf,
    pub paths: Paths,
}

#[cfg(unix)]
impl SystemDiscord {
    fn matching(target: &Target) -> Vec<u32> {
        crate::process::list().into_iter()
            .filter(|running| running.path == target.exe_path || crate::fsutil::is_within(&running.path, &target.path) && running.path != target.path)
            .map(|running| running.pid).collect()
    }

    /// Runs the helper with administrator rights.
    fn privileged(&self, arguments: &[String]) -> Result<()> {
        let quote = |value: &str| format!("'{}'", value.replace('\'', "'\\''"));
        let output = if cfg!(target_os = "linux") {
            // pkexec cannot run files from the AppImage mount, so a verified copy runs instead.
            let fingerprint = crate::fsutil::sha256_file(&self.helper)?;
            let cache = self.paths.local_dir.join("installer");
            fs::create_dir_all(&cache)?;
            let cached = cache.join(format!("moggcord-patch-{}", &fingerprint[..16]));
            fs::copy(&self.helper, &cached)?;
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&cached, fs::Permissions::from_mode(0o755))?;
            if crate::fsutil::sha256_file(&cached)? != fingerprint { bail!("The cached helper is damaged. Download a fresh installer."); }
            std::process::Command::new("pkexec").arg(&cached).args(arguments).output().map_err(|error| {
                if error.kind() == std::io::ErrorKind::NotFound { anyhow::anyhow!("The system permission tool is unavailable. Install polkit, or use a writable Discord tar.gz installation in your home folder.") } else { error.into() }
            })?
        } else {
            let command = std::iter::once(self.helper.to_string_lossy().to_string()).chain(arguments.iter().cloned())
                .map(|part| quote(&part)).collect::<Vec<_>>().join(" ");
            let script = format!("do shell script \"{}\" with administrator privileges", command.replace('\\', "\\\\").replace('"', "\\\""));
            std::process::Command::new("/usr/bin/osascript").args(["-e", &script]).output()?
        };
        if output.status.success() { return Ok(()); }
        let message = String::from_utf8_lossy(&output.stderr).trim().lines().last().unwrap_or_default().to_string();
        bail!(if message.is_empty() { "Permission was not granted. Discord was not changed.".to_string() } else { message })
    }
}

#[cfg(unix)]
impl UnixControl for SystemDiscord {
    fn stop(&self, target: &Target) -> Result<()> {
        for force in [false, true] {
            for pid in Self::matching(target) { crate::process::signal(pid, force)?; }
            for _ in 0..20 {
                if Self::matching(target).is_empty() { return Ok(()); }
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        }
        bail!("Discord could not be closed. Close the selected Discord and try again.")
    }

    fn start(&self, target: &Target) -> Result<()> {
        let mut command = if cfg!(target_os = "macos") {
            let mut open = std::process::Command::new("/usr/bin/open");
            open.arg("-a").arg(&target.path);
            open
        } else { std::process::Command::new(&target.exe_path) };
        command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn()?;
        Ok(())
    }

    fn patch(&self, action: Action, target: &Target, dist_dir: &Path) -> Result<()> {
        if crate::fsutil::is_writable_dir(&target.resources) { return patch(action, &target.resources, dist_dir); }
        self.privileged(&[action.name().to_string(), "--resources".into(), target.resources.to_string_lossy().into(), "--dist".into(), dist_dir.to_string_lossy().into()])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build_info::tests::build_dir;
    use crate::discord::tests::unix_discord;
    use crate::job::Job;
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    struct Fake { events: Mutex<Vec<String>> }

    impl UnixControl for Arc<Fake> {
        fn stop(&self, _: &Target) -> Result<()> { self.events.lock().unwrap().push("stop".into()); Ok(()) }
        fn start(&self, _: &Target) -> Result<()> { self.events.lock().unwrap().push("start".into()); Ok(()) }
        fn patch(&self, action: Action, target: &Target, dist_dir: &Path) -> Result<()> { patch(action, &target.resources, dist_dir) }
    }

    fn setup(dir: &Path) -> (Arc<UnixOperator<Arc<Fake>>>, Arc<Fake>, PathBuf) {
        let root = dir.join("Discord");
        unix_discord(&root);
        let bundled = dir.join("installer").join("desktop");
        build_dir(&bundled, "1.18.42");
        let fake = Arc::new(Fake::default());
        let paths = Paths::resolve("linux", |_| None, &dir.join("home"));
        (Arc::new(UnixOperator { paths, os: "linux".into(), bundled, version: "1.18.42".into(), control: fake.clone() }), fake, root)
    }

    #[test]
    fn installs_and_restores_discord() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, fake, root) = setup(dir.path());
        let job = Job::default();
        let path = root.to_string_lossy().to_string();
        job.start(operator.clone(), "install", path.clone(), false);
        let status = job.wait();
        assert_eq!(status.result, "installed", "{}", status.error);
        let resources = root.join("resources");
        assert!(installed_patcher(&resources).is_some());
        assert!(crate::asar::read_file(&resources.join("_app.asar"), "padding.bin").is_ok(), "Discord's archive is kept");
        assert!(build_info::verify_dir(&operator.paths.dist_dir, Some("1.18.42")).is_ok());
        let registry = fs::read_to_string(operator.paths.data_dir.join("installations.json")).unwrap();
        assert!(registry.contains("stable"));
        assert!(operator.paths.data_dir.join("settings").join("settings.json").exists());
        assert_eq!(*fake.events.lock().unwrap(), ["stop", "start"]);

        job.start(operator.clone(), "install", path.clone(), false);
        assert_eq!(job.wait().result, "alreadyInstalled");
        job.start(operator.clone(), "uninstall", path.clone(), false);
        let status = job.wait();
        assert_eq!(status.result, "uninstalled", "{}", status.error);
        assert!(!resources.join("_app.asar").exists());
        assert!(crate::asar::read_file(&resources.join("app.asar"), "padding.bin").is_ok());
        assert!(!fs::read_to_string(operator.paths.data_dir.join("installations.json")).unwrap().contains("stable"));
    }

    #[test]
    fn keeps_another_mod_until_confirmed_and_never_moves_a_loader_aside() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, _, root) = setup(dir.path());
        let resources = root.join("resources");
        fs::rename(resources.join("app.asar"), resources.join("_app.asar")).unwrap();
        crate::asar::write(&resources.join("app.asar"), &[("index.js", b"require(\"/home/u/Vencord/patcher.js\")"), ("package.json", br#"{"name":"vencord"}"#)]).unwrap();
        let path = root.to_string_lossy().to_string();
        assert!(operator.run(Action::Install, &path, false, &crate::LogProgress).unwrap_err().to_string().contains("Confirm"));
        assert_eq!(operator.run(Action::Install, &path, true, &crate::LogProgress).unwrap().result, "installed");
        assert!(crate::asar::read_file(&resources.join("_app.asar"), "padding.bin").is_ok());

        let lone = dir.path().join("lone");
        fs::create_dir_all(&lone).unwrap();
        crate::asar::write(&lone.join("app.asar"), &[("package.json", br#"{"name":"betterdiscord"}"#)]).unwrap();
        assert!(patch(Action::Install, &lone, Path::new("/dist")).is_err());
        assert!(lone.join("app.asar").exists() && !lone.join("_app.asar").exists());
    }

    #[test]
    fn a_failed_patch_restores_the_previous_build_and_restarts_discord() {
        struct Broken(Arc<Fake>);
        impl UnixControl for Broken {
            fn stop(&self, target: &Target) -> Result<()> { self.0.stop(target) }
            fn start(&self, target: &Target) -> Result<()> { self.0.start(target) }
            fn patch(&self, _: Action, _: &Target, _: &Path) -> Result<()> { bail!("Permission was not granted.") }
        }
        let dir = tempfile::tempdir().unwrap();
        let (operator, fake, root) = setup(dir.path());
        let operator = UnixOperator { paths: operator.paths.clone(), os: "linux".into(), bundled: operator.bundled.clone(), version: "1.18.42".into(), control: Broken(fake.clone()) };
        build_dir(&operator.paths.dist_dir, "1.18.41");
        let error = operator.run(Action::Install, &root.to_string_lossy(), false, &crate::LogProgress).unwrap_err();
        assert_eq!(error.to_string(), "Permission was not granted.");
        assert_eq!(build_info::verify_dir(&operator.paths.dist_dir, None).unwrap(), "1.18.41");
        assert_eq!(*fake.events.lock().unwrap(), ["stop", "start"]);
        assert!(!with_suffix(&operator.paths.dist_dir, ".installer-backup").exists());
    }
}

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

use std::path::{Path, PathBuf};

/// Where Moggcord keeps its files for the current user.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Paths {
    /// Settings, themes and the list of patched Discord installations.
    pub data_dir: PathBuf,
    /// Downloaded program files and the installer log.
    pub local_dir: PathBuf,
    /// The desktop build Discord loads (`patcher.js` and friends).
    pub dist_dir: PathBuf,
}

impl Paths {
    /// The paths for this computer and user.
    pub fn current() -> Self {
        let home = home_dir();
        Self::resolve(std::env::consts::OS, |name| std::env::var(name).ok().filter(|value| !value.is_empty()), &home)
    }

    /// The paths for `os` (`windows`, `macos` or `linux`), reading variables through `env`.
    pub fn resolve(os: &str, env: impl Fn(&str) -> Option<String>, home: &Path) -> Self {
        match os {
            "windows" => {
                let roaming = env("APPDATA").map(PathBuf::from).unwrap_or_else(|| home.join("AppData").join("Roaming"));
                let local = env("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| home.join("AppData").join("Local"));
                let local_dir = local.join("Moggcord");
                // The Windows installer has always kept the build directly in dist.
                Paths { data_dir: roaming.join("Moggcord"), dist_dir: local_dir.join("dist"), local_dir }
            }
            "macos" => {
                let support = home.join("Library").join("Application Support");
                let local_dir = support.join("Moggcord");
                Paths { data_dir: local_dir.clone(), dist_dir: local_dir.join("dist").join("desktop"), local_dir }
            }
            _ => {
                let config = env("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".config"));
                let data = env("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".local").join("share"));
                let local_dir = data.join("Moggcord");
                Paths { data_dir: config.join("Moggcord"), dist_dir: local_dir.join("dist").join("desktop"), local_dir }
            }
        }
    }

    pub fn log_file(&self) -> PathBuf {
        self.local_dir.join("installer.log")
    }
}

/// The current user's home folder.
pub fn home_dir() -> PathBuf {
    let variable = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(variable).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

#[cfg(test)]
mod tests {
    use super::Paths;
    use std::path::{Path, PathBuf};

    #[test]
    fn matches_the_previous_installers() {
        let home = Path::new("/home/user");
        let linux = Paths::resolve("linux", |_| None, home);
        assert_eq!(linux.data_dir, home.join(".config").join("Moggcord"));
        assert_eq!(linux.dist_dir, home.join(".local").join("share").join("Moggcord").join("dist").join("desktop"));
        let mac = Paths::resolve("macos", |_| None, home);
        assert_eq!(mac.dist_dir, home.join("Library/Application Support/Moggcord/dist/desktop"));
        let windows = Paths::resolve("windows", |name| match name {
            "APPDATA" => Some("C:/Users/u/AppData/Roaming".into()),
            "LOCALAPPDATA" => Some("C:/Users/u/AppData/Local".into()),
            _ => None,
        }, home);
        assert_eq!(windows.dist_dir, PathBuf::from("C:/Users/u/AppData/Local").join("Moggcord").join("dist"));
        assert_eq!(windows.log_file(), PathBuf::from("C:/Users/u/AppData/Local").join("Moggcord").join("installer.log"));
    }
}

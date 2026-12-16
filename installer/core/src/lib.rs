/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Shared logic of the Moggcord desktop installers.
//!
//! The same crate drives the Windows, macOS and Linux installers and the
//! privileged `moggcord-patch` helper. Everything that only changes files is
//! platform independent, so the test suite covers it on every runner.

pub mod asar;
pub mod build_info;
pub mod discord;
pub mod dist;
pub mod fsutil;
pub mod job;
pub mod log;
pub mod loader;
pub mod paths;
pub mod process;
pub mod settings;
pub mod unix;
pub mod version;
pub mod windows;

#[cfg(windows)]
pub mod self_update;

/// The GitHub repository that publishes Moggcord releases.
pub const REPOSITORY: &str = "caedesdev/moggcord";

/// Receives progress while an operation runs: percent, label and optional
/// downloaded and total megabytes.
pub trait Progress: Send + Sync {
    fn report(&self, percent: f64, label: &str, megabytes: Option<(f64, f64)>);
}

/// A progress sink that only writes to the log, used by command line modes.
pub struct LogProgress;

impl Progress for LogProgress {
    fn report(&self, percent: f64, label: &str, _megabytes: Option<(f64, f64)>) {
        println!("[Moggcord] {label} ({percent:.0}%)");
    }
}

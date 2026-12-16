/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! `moggcord-patch install|repair|uninstall --resources <dir> --dist <dir>`
//!
//! The macOS and Linux installers run this helper with administrator rights
//! when Discord belongs to the system. It only swaps Discord's `app.asar` for
//! the Moggcord loader or back, and refuses anything that is not Discord.

use moggcord_installer_core::{discord, job::Action, unix};
use std::path::PathBuf;
use std::process::ExitCode;

fn main() -> ExitCode {
    match run(std::env::args().skip(1).collect()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => { eprintln!("{error}"); ExitCode::FAILURE }
    }
}

fn run(arguments: Vec<String>) -> anyhow::Result<()> {
    let usage = "Usage: moggcord-patch install|repair|uninstall --resources <dir> --dist <dir>";
    let action = arguments.first().and_then(|action| Action::parse(action)).ok_or_else(|| anyhow::anyhow!(usage))?;
    let value = |flag: &str| arguments.windows(2).find(|pair| pair[0] == flag).map(|pair| PathBuf::from(&pair[1]));
    let resources = value("--resources").ok_or_else(|| anyhow::anyhow!(usage))?;
    let dist = value("--dist").ok_or_else(|| anyhow::anyhow!(usage))?;
    if !dist.is_absolute() || !dist.ends_with("Moggcord/dist/desktop") { anyhow::bail!("The Moggcord folder is not where the installer keeps it."); }
    // Only a folder that resolves to a Discord installation is changed.
    let root = resources.parent().ok_or_else(|| anyhow::anyhow!(usage))?;
    let root = if root.ends_with("Contents") { root.parent().unwrap_or(root) } else { root };
    let target = discord::resolve_unix(&root.to_string_lossy(), std::env::consts::OS)?;
    if target.resources != resources { anyhow::bail!("This folder is not the resources folder of a Discord installation."); }
    unix::patch(action, &target.resources, &dist)
}

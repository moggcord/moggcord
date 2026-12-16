/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Closing and starting Discord.

use std::path::PathBuf;

/// A running program and the executable it was started from.
#[derive(Clone, Debug)]
pub struct Running {
    pub pid: u32,
    pub path: PathBuf,
}

#[cfg(windows)]
mod platform {
    use super::Running;
    use std::path::{Path, PathBuf};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE};

    struct Handle(HANDLE);

    impl Drop for Handle {
        fn drop(&mut self) { unsafe { CloseHandle(self.0); } }
    }

    fn open(pid: u32, access: u32) -> Option<Handle> {
        let handle = unsafe { OpenProcess(access, 0, pid) };
        (!handle.is_null()).then_some(Handle(handle))
    }

    /// The executable of a process, read with limited access so it works on
    /// programs of the same user without extra rights.
    pub fn executable(pid: u32) -> Option<PathBuf> {
        let handle = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
        let mut buffer = vec![0u16; 32_768];
        let mut size = buffer.len() as u32;
        let ok = unsafe { QueryFullProcessImageNameW(handle.0, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut size) };
        (ok != 0).then(|| PathBuf::from(String::from_utf16_lossy(&buffer[..size as usize])))
    }

    /// Every process whose executable name is in `names` (without `.exe`).
    pub fn find(names: &[&str]) -> Vec<Running> {
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE_VALUE { return Vec::new(); }
        let snapshot = Handle(snapshot);
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found = Vec::new();
        let mut more = unsafe { Process32FirstW(snapshot.0, &mut entry) } != 0;
        while more {
            let length = entry.szExeFile.iter().position(|&unit| unit == 0).unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..length]);
            let stem = name.strip_suffix(".exe").or_else(|| name.strip_suffix(".EXE")).unwrap_or(&name);
            if names.iter().any(|wanted| wanted.eq_ignore_ascii_case(stem)) {
                if let Some(path) = executable(entry.th32ProcessID) { found.push(Running { pid: entry.th32ProcessID, path }); }
            }
            more = unsafe { Process32NextW(snapshot.0, &mut entry) } != 0;
        }
        found
    }

    /// Ends a process and waits up to `wait_ms` for it to exit.
    pub fn kill(pid: u32, wait_ms: u32) -> std::io::Result<()> {
        let handle = open(pid, PROCESS_TERMINATE | PROCESS_SYNCHRONIZE).ok_or_else(std::io::Error::last_os_error)?;
        if unsafe { TerminateProcess(handle.0, 1) } == 0 { return Err(std::io::Error::last_os_error()); }
        unsafe { WaitForSingleObject(handle.0, wait_ms); }
        Ok(())
    }

    /// True when this installer runs with administrator rights.
    pub fn is_elevated() -> bool {
        unsafe { windows_sys::Win32::UI::Shell::IsUserAnAdmin() != 0 }
    }

    /// Opens a file, folder or link with its default program.
    pub fn open_with_shell(target: &Path) -> std::io::Result<()> {
        std::process::Command::new("explorer.exe").arg(target).spawn().map(|_| ())
    }
}

#[cfg(unix)]
mod platform {
    use super::Running;
    use std::path::PathBuf;
    use std::process::Command;

    /// Every process of this user, with its executable.
    pub fn list() -> Vec<Running> {
        let me = std::process::id();
        let uid = unsafe { libc::getuid() };
        let Ok(output) = Command::new("/bin/ps").args(["-axo", "pid=,uid=,comm="]).output() else { return Vec::new() };
        String::from_utf8_lossy(&output.stdout).lines().filter_map(|line| {
            let mut parts = line.trim().splitn(3, char::is_whitespace);
            let pid: u32 = parts.next()?.parse().ok()?;
            let owner: u32 = parts.next()?.trim().parse().ok()?;
            let command = parts.next()?.trim().to_string();
            if owner != uid || pid == me { return None; }
            let path = if cfg!(target_os = "linux") { std::fs::read_link(format!("/proc/{pid}/exe")).ok()? } else { PathBuf::from(command) };
            Some(Running { pid, path })
        }).collect()
    }

    pub fn signal(pid: u32, force: bool) -> std::io::Result<()> {
        let result = unsafe { libc::kill(pid as libc::pid_t, if force { libc::SIGKILL } else { libc::SIGTERM }) };
        let error = std::io::Error::last_os_error();
        if result == 0 || error.raw_os_error() == Some(libc::ESRCH) { Ok(()) } else { Err(error) }
    }
}

pub use platform::*;

/// Opens a web address or file with the system's default program.
pub fn open_external(target: &str) -> std::io::Result<()> {
    #[cfg(windows)]
    { std::process::Command::new("rundll32.exe").args(["url.dll,FileProtocolHandler", target]).spawn().map(|_| ()) }
    #[cfg(target_os = "macos")]
    { std::process::Command::new("/usr/bin/open").arg(target).spawn().map(|_| ()) }
    #[cfg(all(unix, not(target_os = "macos")))]
    { std::process::Command::new("xdg-open").arg(target).spawn().map(|_| ()) }
}

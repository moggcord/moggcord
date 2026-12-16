/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

/// Resolves links and `..` like `realpath`, without Windows' `\\?\` prefix.
pub fn canonical(path: &Path) -> io::Result<PathBuf> {
    let resolved = fs::canonicalize(path)?;
    #[cfg(windows)]
    {
        let text = resolved.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") { return Ok(PathBuf::from(format!(r"\\{rest}"))); }
        if let Some(rest) = text.strip_prefix(r"\\?\") { return Ok(PathBuf::from(rest)); }
    }
    Ok(resolved)
}

/// Makes `path` absolute and removes `.` and `..` without touching the disk.
pub fn absolute(path: &Path) -> PathBuf {
    let joined = if path.is_absolute() { path.to_path_buf() } else {
        std::env::current_dir().map(|dir| dir.join(path)).unwrap_or_else(|_| path.to_path_buf())
    };
    let mut clean = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => { clean.pop(); }
            other => clean.push(other),
        }
    }
    clean
}

/// Compares two paths, ignoring case on Windows and macOS like the file systems do.
pub fn same_path(left: &Path, right: &Path) -> bool {
    let normalize = |path: &Path| {
        let text = path.to_string_lossy().replace('\\', "/");
        let text = text.trim_end_matches('/').to_string();
        if cfg!(any(windows, target_os = "macos")) { text.to_lowercase() } else { text }
    };
    normalize(left) == normalize(right)
}

/// True when `path` lies inside `root` (or is `root`).
pub fn is_within(path: &Path, root: &Path) -> bool {
    let path = path.to_string_lossy().replace('\\', "/");
    let mut root = root.to_string_lossy().replace('\\', "/");
    if !root.ends_with('/') { root.push('/'); }
    let (path, root) = if cfg!(any(windows, target_os = "macos")) { (path.to_lowercase(), root.to_lowercase()) } else { (path, root) };
    format!("{path}/").starts_with(&root)
}

/// The size of a file, or zero when it does not exist.
pub fn file_size(path: &Path) -> u64 {
    fs::metadata(path).ok().filter(|meta| meta.is_file()).map(|meta| meta.len()).unwrap_or(0)
}

pub fn is_file(path: &Path) -> bool {
    fs::metadata(path).map(|meta| meta.is_file()).unwrap_or(false)
}

pub fn is_dir(path: &Path) -> bool {
    fs::metadata(path).map(|meta| meta.is_dir()).unwrap_or(false)
}

/// Copies a folder tree, replacing files that already exist.
pub fn copy_dir(source: &Path, destination: &Path) -> io::Result<()> {
    fs::create_dir_all(destination)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let target = destination.join(entry.file_name());
        if entry.file_type()?.is_dir() { copy_dir(&entry.path(), &target)?; } else { fs::copy(entry.path(), &target)?; }
    }
    Ok(())
}

/// Removes a folder tree if it exists.
pub fn remove_dir_if_exists(path: &Path) -> io::Result<()> {
    match fs::remove_dir_all(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Removes a file if it exists.
pub fn remove_file_if_exists(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// True when the current user can create files in `directory`.
pub fn is_writable_dir(directory: &Path) -> bool {
    let probe = directory.join(format!(".moggcord-write-test-{}", std::process::id()));
    match fs::OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(_) => { let _ = fs::remove_file(&probe); true }
        Err(_) => false,
    }
}

/// Lowercase hex SHA-256 of a byte slice.
pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

/// Lowercase hex SHA-256 of a file, read in chunks.
pub fn sha256_file(path: &Path) -> io::Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 { break; }
        hasher.update(&buffer[..count]);
    }
    Ok(hex::encode(hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_containment_by_whole_folder_names() {
        assert!(is_within(Path::new("/a/b/c"), Path::new("/a/b")));
        assert!(is_within(Path::new("/a/b"), Path::new("/a/b/")));
        assert!(!is_within(Path::new("/a/bc"), Path::new("/a/b")));
    }

    #[test]
    fn cleans_relative_parts() {
        let path = absolute(Path::new("/x/y/../z/./w"));
        assert!(same_path(&path, &absolute(Path::new("/x/z/w"))));
    }
}

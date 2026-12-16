/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Just enough of Electron's ASAR format to write the small loader archive
//! and to read single files from Discord's own `app.asar`.

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Map, Value};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

/// Writes an archive that holds the given files at its top level.
pub fn write(path: &Path, files: &[(&str, &[u8])]) -> Result<()> {
    let mut entries = Map::new();
    let mut offset = 0usize;
    for (name, bytes) in files {
        entries.insert((*name).to_string(), json!({ "size": bytes.len(), "offset": offset.to_string() }));
        offset += bytes.len();
    }
    let header = serde_json::to_vec(&json!({ "files": entries }))?;
    let aligned = (header.len() + 3) & !3;
    let mut output = Vec::with_capacity(16 + aligned + offset);
    for value in [4, aligned + 8, aligned + 4, header.len()] {
        output.extend_from_slice(&u32::try_from(value).context("The archive header is too large.")?.to_le_bytes());
    }
    output.extend_from_slice(&header);
    output.resize(16 + aligned, 0);
    for (_, bytes) in files { output.extend_from_slice(bytes); }
    let mut file = File::create(path).with_context(|| format!("Could not write {}", path.display()))?;
    file.write_all(&output)?;
    file.sync_all()?;
    Ok(())
}

/// Reads one file from an archive, following `dir/name` paths.
pub fn read_file(path: &Path, name: &str) -> Result<Vec<u8>> {
    let mut file = File::open(path).with_context(|| format!("Could not open {}", path.display()))?;
    let mut prefix = [0u8; 16];
    file.read_exact(&mut prefix).context("The archive is too short.")?;
    let word = |index: usize| u32::from_le_bytes(prefix[index * 4..index * 4 + 4].try_into().unwrap()) as u64;
    if word(0) != 4 { bail!("This is not an ASAR archive."); }
    let header_size = word(1);
    let json_size = word(3);
    let total = fs::metadata(path)?.len();
    if json_size + 16 > total || header_size + 8 > total || json_size > 64 * 1024 * 1024 { bail!("The archive header is damaged."); }
    let mut header = vec![0u8; json_size as usize];
    file.read_exact(&mut header)?;
    let header: Value = serde_json::from_slice(&header).context("The archive header is not valid JSON.")?;
    let mut node = &header;
    for part in name.split('/') {
        node = node.get("files").and_then(|files| files.get(part)).ok_or_else(|| anyhow!("{name} is not in the archive."))?;
    }
    if node.get("unpacked").and_then(Value::as_bool) == Some(true) {
        let mut outside = path.as_os_str().to_owned();
        outside.push(".unpacked");
        return Ok(fs::read(Path::new(&outside).join(name))?);
    }
    let size = node.get("size").and_then(Value::as_u64).ok_or_else(|| anyhow!("{name} has no size."))?;
    let offset: u64 = node.get("offset").and_then(Value::as_str).and_then(|text| text.parse().ok())
        .ok_or_else(|| anyhow!("{name} has no offset."))?;
    let start = 8 + header_size + offset;
    if start + size > total { bail!("{name} lies outside the archive."); }
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = vec![0u8; size as usize];
    file.read_exact(&mut bytes)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.asar");
        write(&path, &[("index.js", b"require('x');"), ("package.json", b"{\"name\":\"discord\"}")]).unwrap();
        assert_eq!(read_file(&path, "index.js").unwrap(), b"require('x');");
        assert_eq!(read_file(&path, "package.json").unwrap(), b"{\"name\":\"discord\"}");
        assert!(read_file(&path, "missing.js").is_err());
    }

    #[test]
    fn uses_the_electron_header_layout() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.asar");
        write(&path, &[("a", b"1")]).unwrap();
        let bytes = fs::read(&path).unwrap();
        let header = br#"{"files":{"a":{"offset":"0","size":1}}}"#;
        let aligned = (header.len() + 3) & !3;
        assert_eq!(&bytes[0..4], &4u32.to_le_bytes());
        assert_eq!(&bytes[4..8], &((aligned + 8) as u32).to_le_bytes());
        assert_eq!(&bytes[16..16 + header.len()], header);
        assert_eq!(bytes.last(), Some(&b'1'));
    }
}

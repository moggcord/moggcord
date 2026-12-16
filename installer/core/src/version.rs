/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

use std::cmp::Ordering;
use std::fmt;

/// A dotted numeric version such as `1.18.99` or Discord's `1.0.9273`.
#[derive(Clone, Debug)]
pub struct Version(Vec<u64>);

impl Version {
    /// Parses two to four numeric parts, with an optional leading `v`.
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        let text = text.strip_prefix('v').unwrap_or(text);
        let parts: Option<Vec<u64>> = text.split('.').map(|part| {
            if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) { None } else { part.parse().ok() }
        }).collect();
        parts.filter(|parts| (2..=4).contains(&parts.len())).map(Version)
    }

    /// Parses exactly `MAJOR.MINOR.PATCH`, the form releases are tagged with.
    pub fn parse_release(text: &str) -> Option<Self> {
        Self::parse(text).filter(|version| version.0.len() == 3)
    }

    fn part(&self, index: usize) -> u64 {
        self.0.get(index).copied().unwrap_or(0)
    }

    pub fn major(&self) -> u64 { self.part(0) }
    pub fn minor(&self) -> u64 { self.part(1) }
    pub fn patch(&self) -> u64 { self.part(2) }
}

impl Ord for Version {
    fn cmp(&self, other: &Self) -> Ordering {
        (0..4).map(|index| self.part(index).cmp(&other.part(index)))
            .find(|order| order.is_ne()).unwrap_or(Ordering::Equal)
    }
}

impl PartialEq for Version {
    fn eq(&self, other: &Self) -> bool { self.cmp(other).is_eq() }
}

impl Eq for Version {}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> { Some(self.cmp(other)) }
}

impl fmt::Display for Version {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text: Vec<String> = self.0.iter().map(u64::to_string).collect();
        formatter.write_str(&text.join("."))
    }
}

#[cfg(test)]
mod tests {
    use super::Version;

    #[test]
    fn compares_numerically() {
        assert!(Version::parse("1.0.9273").unwrap() > Version::parse("1.0.927").unwrap());
        assert!(Version::parse("v1.18.99").unwrap() < Version::parse("1.19.0").unwrap());
        assert_eq!(Version::parse("1.2").unwrap(), Version::parse("1.2.0").unwrap());
    }

    #[test]
    fn rejects_malformed_text() {
        for text in ["", "1", "1..2", "1.2.x", "1.2.3.4.5", "-1.2.3", "1.2.3-beta"] {
            assert!(Version::parse(text).is_none(), "{text}");
        }
        assert!(Version::parse_release("1.2").is_none());
        assert_eq!(Version::parse_release("v1.18.99").unwrap().to_string(), "1.18.99");
    }
}

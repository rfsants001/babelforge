//! Patch manifest: parse + validation mirroring `PatchManifestSchema`
//! (`packages/contracts/src/patch.ts`). Unknown fields are ignored (as Zod does by default).

use crate::error::Error;
use crate::hash::is_sha256;
use crate::pathguard::{validate_rel, validate_target_rel};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::Read;
use std::path::Path;

/// Manifests are small JSON documents; refuse to read anything larger.
pub const MAX_MANIFEST_BYTES: u64 = 16 * 1024 * 1024;
pub const MAX_OPERATIONS: usize = 100_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OpKind {
    Diff,
    Add,
    RemoveAdded,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub op: OpKind,
    pub path: String,
    #[serde(default)]
    pub source_hash: Option<String>,
    pub target_hash: String,
    pub payload: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatibleBuild {
    #[serde(default)]
    pub store_build_id: Option<String>,
    pub anchor_file: String,
    pub anchor_hash: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StoreRef {
    pub store: String,
    #[serde(default, rename = "appId")]
    pub app_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum LocateStrategy {
    Registry {
        hive: String,
        key: String,
        value: String,
    },
    SteamLibrary {
        #[serde(rename = "appId")]
        app_id: String,
    },
    EpicManifest {
        #[serde(rename = "catalogItemId")]
        catalog_item_id: String,
    },
    GogRegistry {
        #[serde(rename = "gameId")]
        game_id: String,
    },
    Manual,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    pub title: String,
    pub stores: Vec<StoreRef>,
    pub compatible_builds: Vec<CompatibleBuild>,
    pub locate: Vec<LocateStrategy>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Language {
    pub source: String,
    pub target: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Generator {
    pub name: String,
    pub version: String,
    pub adapter_id: String,
    pub adapter_version: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub schema_version: u32,
    pub patch_id: String,
    pub name: String,
    pub version: String,
    pub game: Game,
    pub language: Language,
    pub authors: Vec<String>,
    pub translation_license: String,
    pub generator: Generator,
    pub operations: Vec<Operation>,
    pub created_at: String,
    pub disclaimer: String,
}

fn bad(msg: impl Into<String>) -> Error {
    Error::invalid("INVALID_MANIFEST", msg)
}

/// ULID as in the contracts regex `^[0-9A-HJKMNP-TV-Z]{26}$`. Also used for CLI `--patch-id`,
/// which therefore is always a safe single path segment.
pub fn is_ulid(s: &str) -> bool {
    s.len() == 26
        && s.bytes().all(|c| {
            c.is_ascii_digit()
                || (c.is_ascii_uppercase() && !matches!(c, b'I' | b'L' | b'O' | b'U'))
        })
}

fn is_semver(s: &str) -> bool {
    // ^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$
    let ident = |x: &str| {
        !x.is_empty()
            && x.bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'.' || c == b'-')
    };
    let (core_pre, build) = match s.split_once('+') {
        Some((a, b)) => (a, Some(b)),
        None => (s, None),
    };
    if let Some(b) = build {
        if !ident(b) {
            return false;
        }
    }
    let (core, pre) = match core_pre.split_once('-') {
        Some((a, b)) => (a, Some(b)),
        None => (core_pre, None),
    };
    if let Some(p) = pre {
        if !ident(p) {
            return false;
        }
    }
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit()))
}

fn is_lang_tag(s: &str) -> bool {
    // ^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$
    let mut it = s.split('-');
    let first = it.next().unwrap_or("");
    (2..=3).contains(&first.len())
        && first.bytes().all(|c| c.is_ascii_alphabetic())
        && it.all(|p| (2..=8).contains(&p.len()) && p.bytes().all(|c| c.is_ascii_alphanumeric()))
}

fn is_spdx(s: &str) -> bool {
    // ^[A-Za-z0-9.+-]+( (AND|OR|WITH) [A-Za-z0-9.+-]+)*$
    let id = |x: &str| {
        !x.is_empty()
            && x.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".+-".contains(&c))
    };
    let toks: Vec<&str> = s.split(' ').collect();
    toks.len() % 2 == 1
        && toks.iter().enumerate().all(|(i, t)| {
            if i % 2 == 0 {
                id(t)
            } else {
                matches!(*t, "AND" | "OR" | "WITH")
            }
        })
}

fn is_adapter_id(s: &str) -> bool {
    // ^[a-z0-9][a-z0-9-]*$
    let b = s.as_bytes();
    !b.is_empty()
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

fn is_iso_datetime(s: &str) -> bool {
    // Loose RFC 3339 shape check: YYYY-MM-DDTHH:MM:SS[.fff](Z|±HH:MM)
    let b = s.as_bytes();
    if b.len() < 20 {
        return false;
    }
    let digits = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
    digits(0..4)
        && b[4] == b'-'
        && digits(5..7)
        && b[7] == b'-'
        && digits(8..10)
        && b[10] == b'T'
        && digits(11..13)
        && b[13] == b':'
        && digits(14..16)
        && b[16] == b':'
        && digits(17..19)
}

impl Manifest {
    pub fn load(path: &Path) -> Result<Manifest, Error> {
        let f = std::fs::File::open(path)
            .map_err(|e| bad(format!("cannot open {}: {e}", path.display())))?;
        let mut s = String::new();
        f.take(MAX_MANIFEST_BYTES + 1)
            .read_to_string(&mut s)
            .map_err(|e| bad(format!("cannot read {}: {e}", path.display())))?;
        if s.len() as u64 > MAX_MANIFEST_BYTES {
            return Err(bad("manifest too large"));
        }
        Manifest::parse(&s)
    }

    pub fn parse(s: &str) -> Result<Manifest, Error> {
        let m: Manifest = serde_json::from_str(s).map_err(|e| bad(format!("schema: {e}")))?;
        m.validate()?;
        Ok(m)
    }

    pub fn validate(&self) -> Result<(), Error> {
        if self.schema_version != 1 {
            return Err(bad(format!(
                "unsupported schemaVersion {}",
                self.schema_version
            )));
        }
        if !is_ulid(&self.patch_id) {
            return Err(bad("patchId: expected ULID"));
        }
        if self.name.is_empty() || self.game.title.is_empty() {
            return Err(bad("name/game.title must not be empty"));
        }
        if !is_semver(&self.version) {
            return Err(bad("version: invalid semver"));
        }
        const STORES: [&str; 5] = ["steam", "epic", "gog", "xbox", "manual"];
        if self
            .game
            .stores
            .iter()
            .any(|s| !STORES.contains(&s.store.as_str()))
        {
            return Err(bad("game.stores: unknown store"));
        }
        if self.game.compatible_builds.is_empty() {
            return Err(bad("game.compatibleBuilds must not be empty"));
        }
        for b in &self.game.compatible_builds {
            validate_rel(&b.anchor_file).map_err(|w| unsafe_path(&b.anchor_file, &w))?;
            if !is_sha256(&b.anchor_hash) {
                return Err(bad("anchorHash: expected lowercase hex sha256"));
            }
        }
        if self.game.locate.is_empty() {
            return Err(bad("game.locate must not be empty"));
        }
        for l in &self.game.locate {
            if let LocateStrategy::Registry { hive, .. } = l {
                if hive != "HKLM" && hive != "HKCU" {
                    return Err(bad("locate.hive must be HKLM or HKCU"));
                }
            }
        }
        if !is_lang_tag(&self.language.source) || !is_lang_tag(&self.language.target) {
            return Err(bad("language: invalid BCP 47 tag"));
        }
        if !is_spdx(&self.translation_license) {
            return Err(bad("translationLicense: invalid SPDX id"));
        }
        if self.generator.name != "babelforge" || !is_adapter_id(&self.generator.adapter_id) {
            return Err(bad("generator: invalid name/adapterId"));
        }
        if !is_iso_datetime(&self.created_at) {
            return Err(bad("createdAt: invalid ISO datetime"));
        }
        if self.operations.len() > MAX_OPERATIONS {
            return Err(bad("too many operations"));
        }
        // Windows paths are case-insensitive: two operations on "A.txt" and "a.txt" would
        // target the same file and break backup/rollback bookkeeping.
        let mut seen = HashSet::new();
        for o in &self.operations {
            validate_target_rel(&o.path).map_err(|w| unsafe_path(&o.path, &w))?;
            validate_rel(&o.payload).map_err(|w| unsafe_path(&o.payload, &w))?;
            if !seen.insert(o.path.to_lowercase()) {
                return Err(bad(format!("duplicate operation path {}", o.path)));
            }
            if !is_sha256(&o.target_hash) {
                return Err(bad(format!(
                    "{}: targetHash must be lowercase hex sha256",
                    o.path
                )));
            }
            match (o.op, &o.source_hash) {
                (OpKind::Diff, None) => {
                    return Err(bad(format!(
                        "{}: sourceHash is required for op 'diff'",
                        o.path
                    )))
                }
                (_, Some(h)) if !is_sha256(h) => {
                    return Err(bad(format!(
                        "{}: sourceHash must be lowercase hex sha256",
                        o.path
                    )))
                }
                (OpKind::RemoveAdded, _) => {
                    return Err(Error::invalid(
                        "UNSUPPORTED_OPERATION",
                        format!(
                            "{}: op 'remove-added' is not supported by this bf-patcher",
                            o.path
                        ),
                    ))
                }
                _ => {}
            }
        }
        Ok(())
    }
}

fn unsafe_path(p: &str, why: &str) -> Error {
    Error::invalid("UNSAFE_PATH", format!("{p}: {why}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validators() {
        assert!(!is_ulid("01JEXAMPLE0000000000000000")); // contains L/X? X ok, L not
        assert!(is_ulid("01HZY3K8Q4N5P6R7S8T9V0W1X2"));
        assert!(!is_ulid("01hzy3k8q4n5p6r7s8t9v0w1x2"));
        assert!(!is_ulid("../../../../../../../../../"));
        assert!(
            is_semver("1.2.3")
                && is_semver("1.0.0-rc.1+b.5")
                && !is_semver("1.2")
                && !is_semver("v1.2.3")
        );
        assert!(is_lang_tag("pt-BR") && is_lang_tag("en") && !is_lang_tag("p"));
        assert!(is_spdx("CC-BY-4.0") && is_spdx("MIT OR Apache-2.0") && !is_spdx("MIT OR"));
        assert!(is_iso_datetime("2026-12-06T10:00:00Z") && !is_iso_datetime("yesterday"));
    }
}

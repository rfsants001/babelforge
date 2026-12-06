//! Path safety (SECURITY.md T1).
//!
//! `validate_rel` mirrors `SafeRelativePathSchema` from `packages/contracts/src/patch.ts`
//! rule by rule. `Root` then anchors validated paths to a canonical directory and refuses
//! anything that resolves (through symlinks / junctions) outside of it.

use crate::error::Error;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Name of the private state directory inside the game folder. Operations may never touch it.
pub const STATE_DIR: &str = ".babelforge";
/// Suffix of the temporary file written next to each target before the atomic rename.
pub const TMP_SUFFIX: &str = ".bf-tmp";

fn is_windows_reserved(seg: &str) -> bool {
    // Same as /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i: the stem is the part
    // before the first dot.
    let stem = seg.split('.').next().unwrap_or("").to_lowercase();
    match stem.as_str() {
        "con" | "prn" | "aux" | "nul" => true,
        _ => {
            let mut chars = stem.chars();
            let prefix: String = chars.by_ref().take(3).collect();
            if prefix != "com" && prefix != "lpt" {
                return false;
            }
            let rest: Vec<char> = chars.collect();
            rest.len() == 1 && (rest[0].is_ascii_digit() || matches!(rest[0], '¹' | '²' | '³'))
        }
    }
}

/// Validates a manifest-relative path. Returns the list of segments on success.
pub fn validate_rel(p: &str) -> Result<Vec<&str>, String> {
    if p.is_empty() {
        return Err("empty path".into());
    }
    if p.contains('\0') {
        return Err("NUL byte in path".into());
    }
    if p.contains('\\') {
        return Err("backslash not allowed".into());
    }
    if p.contains(':') {
        return Err("colon not allowed (drive letter / alternate data stream)".into());
    }
    if p.starts_with('/') {
        return Err("absolute path not allowed".into());
    }
    let segs: Vec<&str> = p.split('/').collect();
    if segs.contains(&"..") {
        return Err("\"..\" segment not allowed".into());
    }
    if segs.iter().any(|s| s.is_empty()) {
        return Err("empty path segment not allowed".into());
    }
    if segs.contains(&".") {
        return Err("\".\" segment not allowed".into());
    }
    if segs.iter().any(|s| s.ends_with('.') || s.ends_with(' ')) {
        return Err("segment ending with dot or space not allowed".into());
    }
    if segs.iter().any(|s| is_windows_reserved(s)) {
        return Err("Windows reserved device name not allowed".into());
    }
    if p.chars()
        .any(|c| matches!(c, '<' | '>' | '"' | '|' | '?' | '*') || (c as u32) < 0x20)
    {
        return Err("character invalid on Windows".into());
    }
    Ok(segs)
}

/// Extra rules for paths an operation writes to (on top of `validate_rel`): never inside the
/// state directory and never a name that collides with our temp files.
pub fn validate_target_rel(p: &str) -> Result<Vec<&str>, String> {
    let segs = validate_rel(p)?;
    if segs[0].eq_ignore_ascii_case(STATE_DIR) {
        return Err(format!("{STATE_DIR}/ is reserved for the patcher"));
    }
    if p.to_ascii_lowercase().ends_with(TMP_SUFFIX) {
        return Err(format!("names ending with {TMP_SUFFIX} are reserved"));
    }
    Ok(segs)
}

fn unsafe_path(path: &str, why: impl Into<String>) -> Error {
    Error::invalid("UNSAFE_PATH", format!("{path}: {}", why.into()))
}

/// A canonical directory that all resolved paths must stay inside of.
#[derive(Debug, Clone)]
pub struct Root {
    canon: PathBuf,
}

/// Outcome of resolving a relative path below a `Root`.
#[derive(Debug, Clone)]
pub struct Resolved {
    /// Real location (canonical existing ancestor + remaining segments).
    pub path: PathBuf,
    /// Whether the final component currently exists (as a regular file).
    pub exists: bool,
}

impl Root {
    pub fn open(dir: &Path) -> Result<Root, Error> {
        let md = fs::metadata(dir)
            .map_err(|e| Error::invalid("BAD_DIR", format!("{}: {e}", dir.display())))?;
        if !md.is_dir() {
            return Err(Error::invalid(
                "BAD_DIR",
                format!("{} is not a directory", dir.display()),
            ));
        }
        let canon = fs::canonicalize(dir)
            .map_err(|e| Error::invalid("BAD_DIR", format!("{}: {e}", dir.display())))?;
        Ok(Root { canon })
    }

    pub fn path(&self) -> &Path {
        &self.canon
    }

    /// Resolves a manifest path for an operation target (see `validate_target_rel`).
    pub fn resolve_target(&self, rel: &str) -> Result<Resolved, Error> {
        let segs = validate_target_rel(rel).map_err(|w| unsafe_path(rel, w))?;
        let r = self.resolve_segs(rel, &segs)?;
        // Short names (8.3) or symlinks inside the root could still alias the state dir.
        if r.path.starts_with(self.canon.join(STATE_DIR)) {
            return Err(unsafe_path(
                rel,
                "resolves into the patcher state directory",
            ));
        }
        Ok(r)
    }

    /// Resolves a path that must already exist as a regular (non-symlink) file.
    pub fn resolve_existing_file(&self, rel: &str) -> Result<PathBuf, Error> {
        let segs = validate_rel(rel).map_err(|w| unsafe_path(rel, w))?;
        let r = self.resolve_segs(rel, &segs)?;
        if !r.exists {
            return Err(Error::invalid(
                "MISSING_FILE",
                format!("{rel}: file not found"),
            ));
        }
        Ok(r.path)
    }

    /// Resolves `rel` (already validated) below the root:
    /// - the deepest existing ancestor is canonicalized and must be inside the canonical root
    ///   (a symlink/junction pointing outside is rejected);
    /// - an existing intermediate component must be a directory;
    /// - the final component, if it exists, must be a regular file and never a symlink.
    fn resolve_segs(&self, rel: &str, segs: &[&str]) -> Result<Resolved, Error> {
        let mut cur = self.canon.clone();
        let mut existing_depth = 0usize; // number of leading segments (excluding the last) that exist
        for (i, seg) in segs.iter().enumerate() {
            let next = cur.join(seg);
            let last = i + 1 == segs.len();
            match fs::symlink_metadata(&next) {
                Ok(md) => {
                    if last {
                        if md.file_type().is_symlink() {
                            return Err(unsafe_path(rel, "target is a symlink/junction"));
                        }
                        if !md.is_file() {
                            return Err(unsafe_path(rel, "target is not a regular file"));
                        }
                    } else if !(md.is_dir() || md.file_type().is_symlink()) {
                        return Err(unsafe_path(rel, format!("'{seg}' is not a directory")));
                    } else {
                        existing_depth = i + 1;
                    }
                    cur = next;
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => break,
                Err(e) => return Err(Error::io(rel, e)),
            }
        }
        let mut anc = self.canon.clone();
        for s in &segs[..existing_depth] {
            anc.push(s);
        }
        let canon_anc = fs::canonicalize(&anc).map_err(|e| Error::io(rel, e))?;
        if !canon_anc.starts_with(&self.canon) {
            return Err(unsafe_path(
                rel,
                "escapes the root directory (symlink/junction)",
            ));
        }
        if !fs::metadata(&canon_anc)
            .map_err(|e| Error::io(rel, e))?
            .is_dir()
        {
            return Err(unsafe_path(rel, "parent is not a directory"));
        }
        let mut path = canon_anc;
        for s in &segs[existing_depth..] {
            path.push(s);
        }
        let exists = match fs::symlink_metadata(&path) {
            Ok(md) if md.file_type().is_symlink() => {
                return Err(unsafe_path(rel, "target is a symlink/junction"))
            }
            Ok(md) => md.is_file(),
            Err(_) => false,
        };
        Ok(Resolved { path, exists })
    }

    /// Creates the missing parent directories of `rel` one by one, calling `before_create`
    /// with the relative path of each directory right before it is created (journal hook).
    pub fn create_parents(
        &self,
        rel: &str,
        mut before_create: impl FnMut(&str) -> Result<(), Error>,
    ) -> Result<(), Error> {
        let segs = validate_target_rel(rel).map_err(|w| unsafe_path(rel, w))?;
        for i in 1..segs.len() {
            let sub = segs[..i].join("/");
            let p = self.canon.join(&sub);
            match fs::symlink_metadata(&p) {
                Ok(_) => {
                    // Existing: must be a directory that (through any symlink) stays inside.
                    let canon = fs::canonicalize(&p).map_err(|e| Error::io(&sub, e))?;
                    if !canon.starts_with(&self.canon) || !canon.is_dir() {
                        return Err(unsafe_path(&sub, "escapes the root or is not a directory"));
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    before_create(&sub)?;
                    fs::create_dir(&p).map_err(|e| Error::io(&sub, e))?;
                    let md = fs::symlink_metadata(&p).map_err(|e| Error::io(&sub, e))?;
                    if !md.is_dir() || md.file_type().is_symlink() {
                        return Err(unsafe_path(&sub, "created directory is not a directory"));
                    }
                }
                Err(e) => return Err(Error::io(&sub, e)),
            }
        }
        Ok(())
    }
}

/// Creates (if missing) a private directory, refusing symlinks/junctions or non-directories.
pub fn ensure_private_dir(p: &Path) -> Result<(), Error> {
    match fs::symlink_metadata(p) {
        Ok(md) if md.file_type().is_symlink() => Err(Error::invalid(
            "UNSAFE_PATH",
            format!("{} is a symlink/junction", p.display()),
        )),
        Ok(md) if md.is_dir() => Ok(()),
        Ok(_) => Err(Error::invalid(
            "UNSAFE_PATH",
            format!("{} is not a directory", p.display()),
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            fs::create_dir(p).map_err(|e| Error::io(&p.display().to_string(), e))
        }
        Err(e) => Err(Error::io(&p.display().to_string(), e)),
    }
}

/// `true` when the path exists and is a real directory (not a symlink).
pub fn is_private_dir(p: &Path) -> Result<bool, Error> {
    match fs::symlink_metadata(p) {
        Ok(md) if md.file_type().is_symlink() || !md.is_dir() => Err(Error::invalid(
            "UNSAFE_PATH",
            format!("{} is not a plain directory", p.display()),
        )),
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(Error::io(&p.display().to_string(), e)),
    }
}

/// Human-friendly display (drops the Windows `\\?\` verbatim prefix).
pub fn display(p: &Path) -> String {
    let s = p.display().to_string();
    s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_normal_paths() {
        for p in [
            "data/strings.json",
            "a",
            "Game_Data/x.assets",
            "com10",
            "console.txt",
            "lpt",
            "a.b/c d/e",
        ] {
            assert!(validate_rel(p).is_ok(), "{p}");
        }
    }

    #[test]
    fn rejects_malicious_paths() {
        let bad = [
            "",
            "/etc/passwd",
            "../x",
            "a/../../x",
            "a/./b",
            "./a",
            ".",
            "..",
            "a//b",
            "a/",
            "a\\b",
            "..\\x",
            "C:/Windows/x",
            "C:x",
            "file.txt:ads",
            "a/b::$DATA",
            "CON",
            "con.txt",
            "a/Nul",
            "aux.tar.gz",
            "COM1",
            "com9.log",
            "LPT1",
            "lpt²",
            "Com¹.x",
            "a.",
            "a ",
            "dir./x",
            "dir /x",
            "a<b",
            "a>b",
            "a\"b",
            "a|b",
            "a?b",
            "a*b",
            "a\u{1}b",
            "a\nb",
            "a\0b",
        ];
        for p in bad {
            assert!(validate_rel(p).is_err(), "should reject {p:?}");
        }
    }

    #[test]
    fn rejects_reserved_targets() {
        for p in [
            ".babelforge/x",
            ".BabelForge/backup/x",
            "a.txt.bf-tmp",
            "A.TXT.BF-TMP",
        ] {
            assert!(validate_target_rel(p).is_err(), "{p}");
        }
        assert!(validate_target_rel("x/.babelforge/y").is_ok());
    }
}

//! check / apply / uninstall / rollback / status (SPEC §11, SECURITY T1/T2).
//!
//! On-disk state inside the game folder:
//! ```text
//! .babelforge/backup/<patchId>/journal.jsonl        write-ahead journal (fsync per entry)
//! .babelforge/backup/<patchId>/files/NNNN           verified copies of the originals
//! .babelforge/receipts/<patchId>/install-receipt.json
//! ```

use crate::error::{Error, Mismatch};
use crate::events::Events;
#[cfg(any(test, feature = "fault-injection"))]
use crate::fault::Point;
use crate::hash::{sha256_bytes, sha256_file, sha256_if_exists};
use crate::journal::{self, now_rfc3339, Entry, Journal, Receipt, ReceiptFile};
use crate::manifest::{is_ulid, Manifest, OpKind, Operation};
use crate::pathguard::{display, ensure_private_dir, is_private_dir, Root, STATE_DIR, TMP_SUFFIX};
use crate::vpatch;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};

/// Carries the fault plan in test builds; an empty struct in release (no injection code).
#[derive(Debug, Clone, Default)]
pub struct ApplyOptions {
    #[cfg(any(test, feature = "fault-injection"))]
    pub faults: crate::fault::FaultPlan,
}

/// `fault_point!(opts, Point::X)` returns the injected error from the enclosing function.
/// Expands to nothing (the point is not even type-checked) without the feature.
#[cfg(any(test, feature = "fault-injection"))]
macro_rules! fault_point {
    ($opts:expr, $pt:expr) => {
        $opts.faults.hit($pt)?
    };
}
#[cfg(not(any(test, feature = "fault-injection")))]
macro_rules! fault_point {
    ($opts:expr, $pt:expr) => {
        let _ = &$opts;
    };
}

mod update;
pub use update::{apply_update, check_update};

struct StatePaths {
    state: PathBuf,
    backup_base: PathBuf,
    backup: PathBuf,
    journal: PathBuf,
    receipts_base: PathBuf,
    receipt_dir: PathBuf,
    receipt: PathBuf,
}

/// The state dir must never be a symlink/junction: backups, journal and receipts would
/// otherwise be read from (or written to) a location outside the game folder.
fn guard_state(root: &Root) -> Result<(), Error> {
    is_private_dir(&root.path().join(STATE_DIR)).map(|_| ())
}

fn state_paths(root: &Root, id: &str) -> StatePaths {
    let state = root.path().join(STATE_DIR);
    let backup_base = state.join("backup");
    let backup = backup_base.join(id);
    let receipts_base = state.join("receipts");
    let receipt_dir = receipts_base.join(id);
    StatePaths {
        journal: backup.join("journal.jsonl"),
        receipt: receipt_dir.join("install-receipt.json"),
        state,
        backup_base,
        backup,
        receipts_base,
        receipt_dir,
    }
}

fn check_patch_id(id: &str) -> Result<(), Error> {
    if is_ulid(id) {
        Ok(())
    } else {
        Err(Error::invalid("BAD_PATCH_ID", "--patch-id must be a ULID"))
    }
}

fn ioe(what: &Path, e: io::Error) -> Error {
    Error::io(&display(what), e)
}

fn tmp_path(target: &Path) -> PathBuf {
    let mut name: OsString = target.file_name().map(OsString::from).unwrap_or_default();
    name.push(TMP_SUFFIX);
    target.with_file_name(name)
}

fn remove_tmp(target: &Path) -> Result<(), Error> {
    let tmp = tmp_path(target);
    match fs::symlink_metadata(&tmp) {
        // remove_file on a symlink removes the link itself, never what it points to.
        Ok(md) if !md.is_dir() => fs::remove_file(&tmp).map_err(|e| ioe(&tmp, e)),
        Ok(_) => Err(Error::invalid(
            "UNSAFE_PATH",
            format!("{} is a directory", display(&tmp)),
        )),
        Err(_) => Ok(()),
    }
}

/// Writes `<target>.bf-tmp` (fresh file, never through a pre-existing link), fsyncs it and
/// returns its path. On error the temp file is removed.
fn write_tmp(
    target: &Path,
    fill: impl FnOnce(&mut BufWriter<&File>) -> io::Result<()>,
) -> Result<PathBuf, Error> {
    remove_tmp(target)?;
    let tmp = tmp_path(target);
    let f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| ioe(&tmp, e))?;
    let res = (|| {
        let mut w = BufWriter::new(&f);
        fill(&mut w)?;
        w.flush()?;
        drop(w);
        f.sync_all()
    })();
    drop(f);
    if let Err(e) = res {
        let _ = fs::remove_file(&tmp);
        return Err(if e.kind() == io::ErrorKind::InvalidData {
            Error::invalid("PAYLOAD_INVALID", format!("{}: {e}", display(target)))
        } else {
            ioe(target, e)
        });
    }
    Ok(tmp)
}

fn fsync_parent(_p: &Path) {
    #[cfg(unix)]
    if let Some(parent) = _p.parent() {
        if let Ok(d) = File::open(parent) {
            let _ = d.sync_all();
        }
    }
}

/// Atomic replace: `rename` maps to `MoveFileExW(MOVEFILE_REPLACE_EXISTING)`-style semantics on
/// Windows (std), so an existing target is replaced in one step. Because the directory entry is
/// replaced, a hard-linked target never has its other links modified.
fn rename_into(tmp: &Path, target: &Path) -> Result<(), Error> {
    fs::rename(tmp, target).map_err(|e| {
        let _ = fs::remove_file(tmp);
        ioe(target, e)
    })?;
    fsync_parent(target);
    Ok(())
}

fn verify_tmp(tmp: &Path, expected: &str, rel: &str) -> Result<(), Error> {
    let got = sha256_file(tmp).map_err(|e| ioe(tmp, e))?;
    if got != expected {
        let _ = fs::remove_file(tmp);
        return Err(Error::invalid(
            "TARGET_HASH_MISMATCH",
            format!("{rel}: produced {got}, expected {expected}"),
        ));
    }
    Ok(())
}

/// Restores `target` from a backup copy: the backup hash is verified first, then written via
/// `.bf-tmp` + verify + rename.
fn restore_from(backup: &Path, expected: &str, target: &Path, rel: &str) -> Result<(), Error> {
    match fs::symlink_metadata(backup) {
        Ok(md) if md.is_file() => {}
        _ => {
            return Err(Error::invalid(
                "BACKUP_MISSING",
                format!("{rel}: backup {} missing", display(backup)),
            ))
        }
    }
    let h = sha256_file(backup).map_err(|e| ioe(backup, e))?;
    if h != expected {
        return Err(Error::invalid(
            "BACKUP_CORRUPT",
            format!("{rel}: backup hash {h} != {expected}"),
        ));
    }
    let tmp = write_tmp(target, |w| {
        io::copy(&mut File::open(backup)?, w)?;
        Ok(())
    })?;
    verify_tmp(&tmp, expected, rel)?;
    rename_into(&tmp, target)
}

/// Removes a directory only if it is a real, empty directory. Returns false if left in place.
fn remove_empty_dir(p: &Path) -> bool {
    match fs::symlink_metadata(p) {
        Ok(md) if md.is_dir() && !md.file_type().is_symlink() => fs::remove_dir(p).is_ok(),
        Ok(_) => false,
        Err(_) => true,
    }
}

fn cleanup_state_dirs(sp: &StatePaths) {
    for d in [
        &sp.receipt_dir,
        &sp.receipts_base,
        &sp.backup_base,
        &sp.state,
    ] {
        remove_empty_dir(d);
    }
}

// ---------------------------------------------------------------- check

pub struct Planned {
    pub op: Operation,
    pub target: PathBuf,
    pub source: Option<PathBuf>,
}

fn anchor_mismatches(m: &Manifest, root: &Root) -> Result<Vec<Mismatch>, Error> {
    let mut mism = Vec::new();
    for b in &m.game.compatible_builds {
        let actual = match root.resolve_existing_file(&b.anchor_file) {
            Ok(p) => Some(sha256_file(&p).map_err(|e| ioe(&p, e))?),
            Err(Error::Failed {
                code: "MISSING_FILE",
                ..
            }) => None,
            Err(e) => return Err(e),
        };
        if actual.as_deref() == Some(b.anchor_hash.as_str()) {
            return Ok(vec![]);
        }
        mism.push(Mismatch {
            path: b.anchor_file.clone(),
            kind: if actual.is_some() {
                "anchor-hash"
            } else {
                "anchor-missing"
            },
            expected: Some(b.anchor_hash.clone()),
            actual,
        });
    }
    Ok(mism)
}

/// Read-only verification. Returns the mismatches (empty = compatible) and the resolved plan.
pub fn check_plan(m: &Manifest, root: &Root) -> Result<(Vec<Mismatch>, Vec<Planned>), Error> {
    guard_state(root)?;
    let sp = state_paths(root, &m.patch_id);
    let mut mism = Vec::new();
    if is_private_dir(&sp.receipt_dir)? {
        mism.push(Mismatch {
            path: display(&sp.receipt),
            kind: "already-installed",
            expected: None,
            actual: None,
        });
    } else if is_private_dir(&sp.backup)? {
        mism.push(Mismatch {
            path: display(&sp.backup),
            kind: "pending-transaction",
            expected: None,
            actual: Some("run `bf-patcher rollback` first".into()),
        });
    }
    let (files, plan) = plan_files(m, root, &HashMap::new())?;
    mism.extend(files);
    Ok((mism, plan))
}

fn path_key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

fn plan_files(
    m: &Manifest,
    root: &Root,
    originals: &HashMap<String, Option<PathBuf>>,
) -> Result<(Vec<Mismatch>, Vec<Planned>), Error> {
    let mut mism = anchor_mismatches(m, root)?;
    let mut plan = Vec::with_capacity(m.operations.len());
    let mut real = HashSet::new();
    for op in &m.operations {
        let r = root.resolve_target(&op.path)?;
        // Different manifest paths that resolve to the same file (symlinked dirs inside the
        // root, 8.3 short names) would corrupt the backup bookkeeping.
        let key = path_key(&r.path);
        if !real.insert(key.clone()) {
            return Err(Error::invalid(
                "UNSAFE_PATH",
                format!("{}: aliases another operation", op.path),
            ));
        }
        let source = originals
            .get(&key)
            .cloned()
            .unwrap_or_else(|| r.exists.then(|| r.path.clone()));
        match op.op {
            OpKind::Diff => {
                if let Some(source) = &source {
                    let len = fs::metadata(source).map_err(|e| ioe(source, e))?.len();
                    if len > vpatch::MAX_FILE {
                        mism.push(Mismatch {
                            path: op.path.clone(),
                            kind: "too-large",
                            expected: None,
                            actual: Some(len.to_string()),
                        });
                    } else {
                        let h = sha256_file(source).map_err(|e| ioe(source, e))?;
                        if Some(&h) != op.source_hash.as_ref() {
                            mism.push(Mismatch {
                                path: op.path.clone(),
                                kind: "source-hash",
                                expected: op.source_hash.clone(),
                                actual: Some(h),
                            });
                        }
                    }
                } else {
                    mism.push(Mismatch {
                        path: op.path.clone(),
                        kind: "missing",
                        expected: op.source_hash.clone(),
                        actual: None,
                    });
                }
            }
            OpKind::Add => {
                if let Some(source) = &source {
                    let h = sha256_file(source).map_err(|e| ioe(source, e))?;
                    mism.push(Mismatch {
                        path: op.path.clone(),
                        kind: "exists",
                        expected: None,
                        actual: Some(h),
                    });
                }
            }
            OpKind::RemoveAdded => unreachable!("rejected by manifest validation"),
        }
        plan.push(Planned {
            op: op.clone(),
            target: r.path,
            source,
        });
    }
    Ok((mism, plan))
}

pub fn check(manifest: &Path, game: &Path, ev: &mut Events) -> Result<(), Error> {
    let m = Manifest::load(manifest)?;
    let root = Root::open(game)?;
    let (mism, _) = check_plan(&m, &root)?;
    let compatible = mism.is_empty();
    ev.emit(json!({"event":"result","command":"check","patchId":m.patch_id,"compatible":compatible,"mismatches":mism}));
    if compatible {
        Ok(())
    } else {
        Err(Error::Incompatible { mismatches: mism })
    }
}

// ---------------------------------------------------------------- apply

/// Applies every payload to `io::sink()` and checks `targetHash` before anything is written.
fn dry_run(plan: &[Planned], payloads: &[PathBuf], ev: &mut Events) -> Result<(), Error> {
    for (i, (p, pay)) in plan.iter().zip(payloads).enumerate() {
        ev.emit(json!({"event":"progress","phase":"verify-payload","current":i+1,"total":plan.len(),"path":p.op.path}));
        let mut sink = HashWriter::default();
        write_payload(p, p.source.as_deref(), pay, &mut sink)
            .map_err(|e| Error::invalid("PAYLOAD_INVALID", format!("{}: {e}", p.op.payload)))?;
        let got = sink.finish();
        if got != p.op.target_hash {
            return Err(Error::invalid(
                "PAYLOAD_INVALID",
                format!(
                    "{}: result hash {got} != targetHash {}",
                    p.op.payload, p.op.target_hash
                ),
            ));
        }
    }
    Ok(())
}

fn write_payload(
    p: &Planned,
    source: Option<&Path>,
    pay: &Path,
    out: &mut impl Write,
) -> io::Result<()> {
    if p.op.op == OpKind::Diff {
        let mut src = File::open(source.expect("validated diff source"))?;
        let len = src.metadata()?.len();
        let mut patch = BufReader::new(File::open(pay)?);
        vpatch::apply(&mut src, len, &mut patch, out)?;
    } else {
        io::copy(&mut File::open(pay)?, out)?;
    }
    Ok(())
}

#[derive(Default)]
struct HashWriter(sha2::Sha256);
impl Write for HashWriter {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        sha2::Digest::update(&mut self.0, b);
        Ok(b.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
impl HashWriter {
    fn finish(self) -> String {
        crate::hash::hex(&sha2::Digest::finalize(self.0))
    }
}

pub fn apply(
    manifest: &Path,
    game: &Path,
    payload: &Path,
    ev: &mut Events,
    opts: ApplyOptions,
) -> Result<(), Error> {
    // 1. validate manifest + every path (targets in the game, payloads in the package)
    let m = Manifest::load(manifest)?;
    let root = Root::open(game)?;
    let proot = Root::open(payload)?;
    let payloads = m
        .operations
        .iter()
        .map(|o| proot.resolve_existing_file(&o.payload))
        .collect::<Result<Vec<_>, _>>()?;
    // 2. check: anchors + source hashes; any divergence → exit 10, nothing touched
    let (mism, plan) = check_plan(&m, &root)?;
    if !mism.is_empty() {
        return Err(Error::Incompatible { mismatches: mism });
    }
    dry_run(&plan, &payloads, ev)?;

    // 3..6 transactional part
    let sp = state_paths(&root, &m.patch_id);
    let res = run_tx(&m, &root, &sp, &plan, &payloads, ev, &opts);
    match res {
        Ok(()) => {
            ev.emit(json!({"event":"result","command":"apply","ok":true,"patchId":m.patch_id,"files":plan.len()}));
            Ok(())
        }
        #[cfg(any(test, feature = "fault-injection"))]
        Err(Error::Crashed) => Err(Error::Crashed),
        Err(e) => {
            ev.emit(json!({"event":"progress","phase":"rollback","reason":e.message()}));
            match rollback_inner(&root, &m.patch_id, ev, &opts) {
                Ok(_) => Err(Error::invalid(
                    e.code(),
                    format!("{}; all changes were rolled back", e.message()),
                )),
                Err(re) => Err(Error::RollbackFailed {
                    code: "ROLLBACK_FAILED",
                    message: format!("{} and the rollback failed: {}", e.message(), re.message()),
                    backup_dir: display(&sp.backup),
                }),
            }
        }
    }
}

fn run_tx(
    m: &Manifest,
    root: &Root,
    sp: &StatePaths,
    plan: &[Planned],
    payloads: &[PathBuf],
    ev: &mut Events,
    opts: &ApplyOptions,
) -> Result<(), Error> {
    ensure_private_dir(&sp.state)?;
    ensure_private_dir(&sp.backup_base)?;
    // create_dir (not _all): fails if a concurrent/stale transaction already owns it.
    fs::create_dir(&sp.backup).map_err(|e| ioe(&sp.backup, e))?;
    let files_dir = sp.backup.join("files");
    fs::create_dir(&files_dir).map_err(|e| ioe(&files_dir, e))?;
    let mut j = Journal::create(&sp.journal)?;
    j.append(&Entry::Begin {
        patch_id: m.patch_id.clone(),
        version: m.version.clone(),
    })?;

    // 3. back up every original that will be replaced, verifying the copy
    let mut backups: Vec<Option<String>> = vec![None; plan.len()];
    let total = plan.len();
    for (i, p) in plan.iter().enumerate() {
        if p.op.op != OpKind::Diff {
            continue;
        }
        ev.emit(json!({"event":"progress","phase":"backup","current":i+1,"total":total,"path":p.op.path}));
        let name = format!("files/{:04}", i + 1);
        let dst = sp.backup.join(&name);
        let mut out = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&dst)
            .map_err(|e| ioe(&dst, e))?;
        io::copy(
            &mut File::open(&p.target).map_err(|e| ioe(&p.target, e))?,
            &mut out,
        )
        .map_err(|e| ioe(&dst, e))?;
        out.sync_all().map_err(|e| ioe(&dst, e))?;
        drop(out);
        let h = sha256_file(&dst).map_err(|e| ioe(&dst, e))?;
        let expected = p.op.source_hash.clone().unwrap_or_default();
        if h != expected {
            return Err(Error::invalid(
                "BACKUP_MISMATCH",
                format!(
                    "{}: backup copy hash {h} != sourceHash (file changed during install?)",
                    p.op.path
                ),
            ));
        }
        j.append(&Entry::Backup {
            path: p.op.path.clone(),
            file: name.clone(),
            hash: h,
        })?;
        backups[i] = Some(name);
    }

    fault_point!(opts, Point::AfterBackup);

    // 4. write each result via .bf-tmp → verify targetHash → journal → atomic rename
    let mut created_dirs = Vec::new();
    for (i, (p, pay)) in plan.iter().zip(payloads).enumerate() {
        fault_point!(opts, Point::BeforeOp(i));
        ev.emit(json!({"event":"progress","phase":"write","current":i+1,"total":total,"path":p.op.path}));
        let rel = p.op.path.as_str();
        // Intent is journaled before anything (even the temp file) is created next to the
        // target, so a crash at any point is recoverable by `rollback`.
        let (target, before) = match p.op.op {
            OpKind::Diff => (p.target.clone(), p.op.source_hash.clone()),
            _ => {
                root.create_parents(rel, |d| {
                    created_dirs.push(d.to_string());
                    j.append(&Entry::Mkdir {
                        path: d.to_string(),
                    })
                })?;
                let r = root.resolve_target(rel)?;
                if r.exists {
                    return Err(Error::invalid(
                        "TARGET_EXISTS",
                        format!("{rel}: appeared during install"),
                    ));
                }
                (r.path, None)
            }
        };
        j.append(&Entry::Write {
            op: p.op.op,
            path: rel.to_string(),
            before: before.clone(),
            after: Some(p.op.target_hash.clone()),
        })?;
        // Patch the verified backup instead of reading the live file again.
        let original = backups[i].as_ref().map(|name| sp.backup.join(name));
        let tmp = write_tmp(&target, |w| write_payload(p, original.as_deref(), pay, w))?;
        verify_tmp(&tmp, &p.op.target_hash, rel)?;
        if before.is_none() && fs::symlink_metadata(&target).is_ok() {
            let _ = remove_tmp(&target);
            return Err(Error::invalid(
                "TARGET_EXISTS",
                format!("{rel}: appeared during install"),
            ));
        }
        fault_point!(opts, Point::BeforeRename(i));
        rename_into(&tmp, &target)?;
        fault_point!(opts, Point::AfterRename(i));
    }
    // 5. final verification: every target must now hash to its targetHash
    fault_point!(opts, Point::FinalVerify);
    for p in plan {
        ev.emit(json!({"event":"progress","phase":"verify","path":p.op.path}));
        let got = sha256_file(&p.target).map_err(|e| ioe(&p.target, e))?;
        if got != p.op.target_hash {
            return Err(Error::invalid(
                "TARGET_HASH_MISMATCH",
                format!(
                    "{}: final hash {got}, expected {}",
                    p.op.path, p.op.target_hash
                ),
            ));
        }
    }
    fault_point!(opts, Point::BeforeReceipt);

    // 6. receipt (atomic) then journal "committed"
    ev.emit(json!({"event":"progress","phase":"commit","total":total}));
    let receipt = Receipt {
        receipt_version: 1,
        patch_id: m.patch_id.clone(),
        name: m.name.clone(),
        version: m.version.clone(),
        game_title: m.game.title.clone(),
        installed_at: now_rfc3339(),
        files: plan
            .iter()
            .zip(&backups)
            .map(|(p, b)| ReceiptFile {
                op: p.op.op,
                path: p.op.path.clone(),
                before: p.op.source_hash.clone().filter(|_| p.op.op == OpKind::Diff),
                after: p.op.target_hash.clone(),
                backup: b.clone(),
            })
            .collect(),
        created_dirs,
    };
    ensure_private_dir(&sp.receipts_base)?;
    ensure_private_dir(&sp.receipt_dir)?;
    let body = serde_json::to_vec_pretty(&receipt)
        .map_err(|e| Error::invalid("IO_ERROR", e.to_string()))?;
    let tmp = write_tmp(&sp.receipt, |w| w.write_all(&body))?;
    rename_into(&tmp, &sp.receipt)?;
    fault_point!(opts, Point::AfterReceipt);
    j.append(&Entry::Committed)?;
    Ok(())
}

// ---------------------------------------------------------------- rollback

#[derive(Debug, PartialEq, Eq)]
pub enum RollbackOutcome {
    NothingToDo,
    RolledBack,
}

fn rollback_inner(
    root: &Root,
    id: &str,
    ev: &mut Events,
    opts: &ApplyOptions,
) -> Result<RollbackOutcome, Error> {
    guard_state(root)?;
    let sp = state_paths(root, id);
    if !is_private_dir(&sp.backup)? {
        return Ok(RollbackOutcome::NothingToDo);
    }
    let entries = journal::read(&sp.journal)?;
    let rolled_back = entries.contains(&Entry::RolledBack);
    if entries.contains(&Entry::Committed) && !rolled_back {
        return Err(Error::invalid(
            "COMMITTED",
            format!("patch {id} is fully installed; use `bf-patcher uninstall`"),
        ));
    }
    if !rolled_back {
        let mut errors = Vec::new();
        #[cfg(any(test, feature = "fault-injection"))]
        let mut undo_n = 0usize;
        for e in entries.iter().rev() {
            match e {
                Entry::Write {
                    path,
                    before,
                    after,
                    ..
                } => {
                    ev.emit(json!({"event":"progress","phase":"rollback","path":path}));
                    let res = (|| {
                        fault_point!(opts, Point::RollbackUndo(undo_n));
                        undo_write(
                            root,
                            &sp.backup,
                            &entries,
                            path,
                            before.as_deref(),
                            after.as_deref(),
                        )
                    })();
                    #[cfg(any(test, feature = "fault-injection"))]
                    {
                        undo_n += 1;
                    }
                    if let Err(err) = res {
                        errors.push(err.message());
                    }
                }
                Entry::Backup { path, .. } => {
                    // Stray temp file next to an original that was never replaced.
                    if let Err(err) = root.resolve_target(path).and_then(|r| remove_tmp(&r.path)) {
                        errors.push(err.message());
                    }
                }
                Entry::Mkdir { path } if !remove_empty_dir(&root.path().join(path)) => {
                    ev.emit(json!({"event":"warning","code":"DIR_NOT_EMPTY","path":path}));
                }
                _ => {}
            }
        }
        if !errors.is_empty() {
            return Err(Error::RollbackFailed {
                code: "ROLLBACK_FAILED",
                message: errors.join("; "),
                backup_dir: display(&sp.backup),
            });
        }
        // A crash between receipt and "committed" leaves a receipt for an uncommitted install.
        if is_private_dir(&sp.receipt_dir)? {
            fs::remove_dir_all(&sp.receipt_dir).map_err(|e| ioe(&sp.receipt_dir, e))?;
        }
        Journal::open_append(&sp.journal)?.append(&Entry::RolledBack)?;
    }
    fs::remove_dir_all(&sp.backup).map_err(|e| ioe(&sp.backup, e))?;
    cleanup_state_dirs(&sp);
    Ok(RollbackOutcome::RolledBack)
}

fn undo_write(
    root: &Root,
    backups: &Path,
    entries: &[Entry],
    rel: &str,
    before: Option<&str>,
    after: Option<&str>,
) -> Result<(), Error> {
    let r = root.resolve_target(rel)?;
    remove_tmp(&r.path)?;
    let cur = sha256_if_exists(&r.path).map_err(|e| ioe(&r.path, e))?;
    match before {
        None => match cur.as_deref() {
            None => Ok(()),
            Some(h) if Some(h) == after => fs::remove_file(&r.path).map_err(|e| ioe(&r.path, e)),
            // Not what we wrote: someone else's file. Never delete unknown content.
            Some(_) => Ok(()),
        },
        Some(b) => {
            if cur.as_deref() == Some(b) {
                return Ok(());
            }
            if cur.as_deref() != after {
                return Err(Error::invalid(
                    "TARGET_CHANGED",
                    format!("{rel}: changed during rollback"),
                ));
            }
            let file = entries
                .iter()
                .find_map(|e| match e {
                    Entry::Backup { path, file, .. } if path == rel => Some(file.clone()),
                    _ => None,
                })
                .ok_or_else(|| {
                    Error::invalid("BACKUP_MISSING", format!("{rel}: no backup in journal"))
                })?;
            restore_from(&backups.join(file), b, &r.path, rel)
        }
    }
}

pub fn rollback(game: &Path, id: &str, ev: &mut Events) -> Result<(), Error> {
    rollback_with(game, id, ev, &ApplyOptions::default())
}

/// `rollback` with a fault plan (tests only; the public entry point never injects).
#[cfg(any(test, feature = "fault-injection"))]
pub fn rollback_with_faults(
    game: &Path,
    id: &str,
    ev: &mut Events,
    opts: &ApplyOptions,
) -> Result<(), Error> {
    rollback_with(game, id, ev, opts)
}

fn rollback_with(game: &Path, id: &str, ev: &mut Events, opts: &ApplyOptions) -> Result<(), Error> {
    check_patch_id(id)?;
    let root = Root::open(game)?;
    if update::rollback_update(&root, id, ev)? {
        return Ok(());
    }
    let out = rollback_inner(&root, id, ev, opts)?;
    ev.emit(json!({"event":"result","command":"rollback","ok":true,"patchId":id,
        "action": if out == RollbackOutcome::NothingToDo { "nothing-to-do" } else { "rolled-back" }}));
    Ok(())
}

// ---------------------------------------------------------------- uninstall

pub fn uninstall(game: &Path, id: &str, ev: &mut Events) -> Result<(), Error> {
    uninstall_with(game, id, ev, &ApplyOptions::default(), false)
}

/// Restore only after checking every recorded game file and backup.
pub fn uninstall_strict(game: &Path, id: &str, ev: &mut Events) -> Result<(), Error> {
    uninstall_with(game, id, ev, &ApplyOptions::default(), true)
}

/// `uninstall` with a fault plan (tests only; the public entry point never injects).
#[cfg(any(test, feature = "fault-injection"))]
pub fn uninstall_with_faults(
    game: &Path,
    id: &str,
    ev: &mut Events,
    opts: &ApplyOptions,
) -> Result<(), Error> {
    uninstall_with(game, id, ev, opts, false)
}

fn uninstall_with(
    game: &Path,
    id: &str,
    ev: &mut Events,
    opts: &ApplyOptions,
    strict: bool,
) -> Result<(), Error> {
    check_patch_id(id)?;
    let root = Root::open(game)?;
    guard_state(&root)?;
    let sp = state_paths(&root, id);
    if !is_private_dir(&sp.receipt_dir)? || fs::symlink_metadata(&sp.receipt).is_err() {
        return Err(Error::invalid(
            "NO_RECEIPT",
            format!(
                "no install receipt for patch {id} in {}: it is not installed there (or the folder was cleaned). \
                 If an install was interrupted, use `bf-patcher rollback`.",
                display(root.path())
            ),
        ));
    }
    let _lock = update::lock_install(&sp)?;
    if is_private_dir(&update::update_dir(&sp))? {
        return Err(Error::invalid(
            "UPDATE_PENDING",
            "Finish or roll back the interrupted update first",
        ));
    }
    if strict { update::plain_file(&sp.receipt)?; }
    let receipt = Receipt::load(&sp.receipt)?;
    if receipt.patch_id != id {
        return Err(Error::invalid(
            "CORRUPT_STATE",
            "receipt patchId does not match",
        ));
    }
    if strict { update::verify_receipt_files(&root, &sp, &receipt, true)?; }
    let mut errors = Vec::new();
    let mut skipped = Vec::new();
    let (mut restored, mut removed) = (0usize, 0usize);
    let total = receipt.files.len();
    for (i, f) in receipt.files.iter().enumerate().rev() {
        ev.emit(json!({"event":"progress","phase":"uninstall","current":total-i,"total":total,"path":f.path}));
        let res = (|| -> Result<(), Error> {
            fault_point!(opts, Point::UninstallRestore(total - 1 - i));
            let r = root.resolve_target(&f.path)?;
            remove_tmp(&r.path)?;
            let cur = sha256_if_exists(&r.path).map_err(|e| ioe(&r.path, e))?;
            match (&f.before, cur.as_deref()) {
                (None, None) => {}
                (None, Some(h)) if h == f.after => {
                    fs::remove_file(&r.path).map_err(|e| ioe(&r.path, e))?;
                    removed += 1;
                }
                (Some(b), Some(h)) if h == b => {}
                (Some(_), Some(h)) if h != f.after => {
                    skipped
                        .push(json!({"path":f.path,"reason":"modified-since-install","actual":h}));
                }
                (Some(b), _) => {
                    let bk = sp.backup.join(f.backup.as_deref().unwrap_or_default());
                    restore_from(&bk, b, &r.path, &f.path)?;
                    restored += 1;
                }
                (None, Some(h)) => {
                    skipped
                        .push(json!({"path":f.path,"reason":"modified-since-install","actual":h}));
                }
            }
            Ok(())
        })();
        if let Err(e) = res {
            errors.push(e.message());
        }
    }
    for d in receipt.created_dirs.iter().rev() {
        if !remove_empty_dir(&root.path().join(d)) {
            ev.emit(json!({"event":"warning","code":"DIR_NOT_EMPTY","path":d}));
        }
    }
    for s in &skipped {
        ev.emit(json!({"event":"warning","code":"SKIPPED_MODIFIED","detail":s}));
    }
    if strict && !skipped.is_empty() {
        errors.push("Files changed during restoration; originals remain backed up".into());
    }
    if !errors.is_empty() {
        // Receipt and backup are kept: rerunning uninstall is safe (already restored files
        // are recognised by hash and skipped).
        return Err(Error::RollbackFailed {
            code: "UNINSTALL_FAILED",
            message: errors.join("; "),
            backup_dir: display(&sp.backup),
        });
    }
    if is_private_dir(&sp.backup)? {
        fs::remove_dir_all(&sp.backup).map_err(|e| ioe(&sp.backup, e))?;
    }
    fs::remove_dir_all(&sp.receipt_dir).map_err(|e| ioe(&sp.receipt_dir, e))?;
    cleanup_state_dirs(&sp);
    ev.emit(
        json!({"event":"result","command":"uninstall","ok":true,"patchId":id,
        "restored":restored,"removed":removed,"skipped":skipped}),
    );
    Ok(())
}

// ---------------------------------------------------------------- status

fn list_ulid_dirs(p: &Path) -> Result<Vec<String>, Error> {
    if !is_private_dir(p)? {
        return Ok(vec![]);
    }
    let mut ids: Vec<String> = fs::read_dir(p)
        .map_err(|e| ioe(p, e))?
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| is_ulid(n))
        .collect();
    ids.sort();
    Ok(ids)
}

pub fn status(game: &Path, ev: &mut Events) -> Result<(), Error> {
    status_with_integrity(game, ev, false)
}

pub fn status_with_integrity(game: &Path, ev: &mut Events, verify: bool) -> Result<(), Error> {
    let root = Root::open(game)?;
    guard_state(&root)?;
    let base = state_paths(&root, "x");
    let mut installed = Vec::new();
    for id in list_ulid_dirs(&base.receipts_base)? {
        let sp = state_paths(&root, &id);
        let receipt = (|| {
            if !is_private_dir(&sp.receipt_dir)? {
                return Err(Error::invalid("NO_RECEIPT", "Missing receipt directory"));
            }
            update::plain_file(&sp.receipt)?;
            Receipt::load(&sp.receipt)
        })();
        installed.push(match receipt {
            Ok(r) if r.patch_id == id => {
                let mut files: Vec<_> = r.files.iter().map(|file| (&file.path, &file.after)).collect();
                files.sort_unstable();
                let fingerprint = sha256_bytes(json!(files).to_string().as_bytes());
                let mut item = json!({"patchId":id,"name":r.name,"version":r.version,"gameTitle":r.game_title,
                    "installedAt":r.installed_at,"files":r.files.len(),"revision":fingerprint});
                if verify {
                    let checked = (|| {
                        update::plain_file(&sp.journal)?;
                        if !journal::read(&sp.journal)?.contains(&Entry::Committed)
                            || is_private_dir(&update::update_dir(&sp))?
                        {
                            return Err(Error::invalid("UPDATE_PENDING", "Recovery is required"));
                        }
                        Ok::<_, Error>(update::receipt_conflicts(&root, &sp, &r))
                    })();
                    item["integrity"] = json!(match checked {
                        Ok(details) if details.is_empty() => "verified",
                        Ok(details) => {
                            let changed = details.iter().any(|detail| matches!(detail.kind, "installed-hash" | "installed-missing"));
                            item["conflicts"] = json!(details);
                            if changed { "changed" } else { "unavailable" }
                        }
                        Err(_) => "unavailable",
                    });
                }
                item
            }
            Ok(_) => json!({"patchId":id,"error":"Receipt patchId does not match"}),
            Err(e) => json!({"patchId":id,"error":e.message()}),
        });
    }
    let mut pending = Vec::new();
    for id in list_ulid_dirs(&base.backup_base)? {
        let sp = state_paths(&root, &id);
        let committed = is_private_dir(&sp.backup)?
            && update::plain_file(&sp.journal).is_ok()
            && journal::read(&sp.journal).is_ok_and(|entries| entries.contains(&Entry::Committed));
        if !committed || is_private_dir(&update::update_dir(&sp))? {
            pending.push(
                json!({"patchId":id,"state":"interrupted","hint":"run `bf-patcher rollback`"}),
            );
        }
    }
    ev.emit(json!({"event":"result","command":"status","installed":installed,"pending":pending}));
    Ok(())
}

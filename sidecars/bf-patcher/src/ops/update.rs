//! Updates keep the original install journal and original backups in place. A separate
//! journal protects the translation currently on disk until the new receipt is published.

use super::*;
use crate::hash::sha256_bytes;

pub(super) fn update_dir(sp: &StatePaths) -> PathBuf {
    sp.backup.join("update")
}

pub(super) fn plain_file(path: &Path) -> Result<(), Error> {
    let md = fs::symlink_metadata(path).map_err(|e| ioe(path, e))?;
    if !md.is_file() || md.file_type().is_symlink() {
        return Err(Error::invalid(
            "UNSAFE_PATH",
            format!("{} is not a plain file", display(path)),
        ));
    }
    Ok(())
}

fn has_receipt(sp: &StatePaths) -> Result<bool, Error> {
    Ok(is_private_dir(&sp.receipts_base)? && is_private_dir(&sp.receipt_dir)?)
}

pub(super) fn lock_install(sp: &StatePaths) -> Result<File, Error> {
    if !is_private_dir(&sp.backup_base)? || !is_private_dir(&sp.backup)? {
        return Err(Error::invalid(
            "BACKUP_MISSING",
            "The original patch backup is missing",
        ));
    }
    plain_file(&sp.journal)?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&sp.journal)
        .map_err(|e| ioe(&sp.journal, e))?;
    file.try_lock().map_err(|e| {
        Error::invalid("GAME_BUSY", format!("Cannot lock the installed patch: {e}"))
    })?;
    if !journal::read_from(&file)?.contains(&Entry::Committed) {
        return Err(Error::invalid(
            "UPDATE_PENDING",
            "The original installation must be recovered first",
        ));
    }
    Ok(file)
}

pub(super) struct PriorFile {
    file: ReceiptFile,
    original: Option<PathBuf>,
}

fn load_installed(
    root: &Root,
    sp: &StatePaths,
    m: &Manifest,
) -> Result<(Receipt, HashMap<String, PriorFile>), Error> {
    plain_file(&sp.receipt)?;
    let receipt = Receipt::load(&sp.receipt)?;
    if receipt.patch_id != m.patch_id || receipt.game_title != m.game.title {
        return Err(Error::invalid(
            "UPDATE_CONFLICT",
            "The installed receipt does not match this project",
        ));
    }
    let prior = verify_receipt_files(root, sp, &receipt, false)?;
    Ok((receipt, prior))
}

/// Hash both sides before changing an installed translation. Strict uninstall also permits
/// already-restored files so the operation can be retried after an interruption.
pub(super) fn verify_receipt_files(
    root: &Root,
    sp: &StatePaths,
    receipt: &Receipt,
    allow_restored: bool,
) -> Result<HashMap<String, PriorFile>, Error> {
    let mut prior = HashMap::new();
    let mut backup_names = HashSet::new();
    for file in &receipt.files {
        let (target, item) = inspect_file(root, sp, file, &mut backup_names, allow_restored)
            .map_err(|failure| failure.0)?;
        if prior.insert(target, item).is_some() {
            return Err(Error::invalid(
                "CORRUPT_STATE",
                format!("{}: duplicate target in the receipt", file.path),
            ));
        }
    }
    Ok(prior)
}

pub(super) fn receipt_conflicts(root: &Root, sp: &StatePaths, receipt: &Receipt) -> Vec<Mismatch> {
    let mut names = HashSet::new();
    let mut targets = HashSet::new();
    let mut conflicts = Vec::new();
    for file in &receipt.files {
        match inspect_file(root, sp, file, &mut names, false) {
            Err((_, detail)) => conflicts.push(detail),
            Ok((target, _)) => {
                if !targets.insert(target) {
                    conflicts.push(Mismatch { path: file.path.clone(), kind: "installed-unavailable",
                        expected: Some(file.after.clone()), actual: None });
                }
            }
        }
        if conflicts.len() >= 100 { break; }
    }
    conflicts
}

fn inspect_file<'a>(
    root: &Root,
    sp: &StatePaths,
    file: &'a ReceiptFile,
    backup_names: &mut HashSet<&'a String>,
    allow_restored: bool,
) -> Result<(String, PriorFile), (Error, Mismatch)> {
    let installed = |error, kind, actual| (error, Mismatch {
        path: file.path.clone(), kind, expected: Some(file.after.clone()), actual,
    });
    let target = root.resolve_target(&file.path)
        .map_err(|e| installed(e, "installed-unavailable", None))?.path;
    let current = sha256_if_exists(&target)
        .map_err(|e| installed(ioe(&target, e), "installed-unavailable", None))?;
    let already_restored = allow_restored && (current.is_none() || current == file.before);
    if current.as_deref() != Some(&file.after) && !already_restored {
        let kind = if current.is_none() { "installed-missing" } else { "installed-hash" };
        return Err(installed(Error::invalid("UPDATE_CONFLICT",
            format!("{} changed since installation", file.path)), kind, current));
    }
    let original = if let (Some(name), Some(before)) = (&file.backup, &file.before) {
        let backup_failure = |error, kind, actual| (error, Mismatch {
            path: file.path.clone(), kind, expected: Some(before.clone()), actual,
        });
        if !backup_names.insert(name) || !is_private_dir(&sp.backup.join("files"))
            .map_err(|e| backup_failure(e, "backup-unavailable", None))? {
            return Err(backup_failure(Error::invalid("BACKUP_MISSING",
                format!("{}: missing or duplicate original backup", file.path)), "backup-unavailable", None));
        }
        let backup = sp.backup.join(name);
        plain_file(&backup).map_err(|e| backup_failure(e, "backup-unavailable", None))?;
        let actual = sha256_file(&backup)
            .map_err(|e| backup_failure(ioe(&backup, e), "backup-unavailable", None))?;
        if actual != *before {
            return Err(backup_failure(Error::invalid("BACKUP_CORRUPT",
                format!("{}: original backup does not match the receipt", file.path)), "backup-hash", Some(actual)));
        }
        Some(backup)
    } else {
        None
    };
    Ok((path_key(&target), PriorFile { file: file.clone(), original }))
}

fn update_plan(
    m: &Manifest,
    root: &Root,
    prior: &HashMap<String, PriorFile>,
) -> Result<(Vec<Mismatch>, Vec<Planned>), Error> {
    let originals = prior
        .iter()
        .map(|(key, file)| (key.clone(), file.original.clone()))
        .collect();
    plan_files(m, root, &originals)
}

pub fn check_update(manifest: &Path, game: &Path, ev: &mut Events) -> Result<(), Error> {
    let m = Manifest::load(manifest)?;
    let root = Root::open(game)?;
    guard_state(&root)?;
    let sp = state_paths(&root, &m.patch_id);
    if !has_receipt(&sp)? {
        return check(manifest, game, ev);
    }
    if !is_private_dir(&sp.backup_base)? || !is_private_dir(&sp.backup)? {
        return Err(Error::invalid(
            "BACKUP_MISSING",
            "The original patch backup is missing",
        ));
    }
    let pending = is_private_dir(&update_dir(&sp))?;
    let mismatches = if pending {
        // The install step first recovers a previous update before validating its sources.
        anchor_mismatches(&m, &root)?
    } else {
        plain_file(&sp.journal)?;
        if !journal::read(&sp.journal)?.contains(&Entry::Committed) {
            return Err(Error::invalid(
                "UPDATE_PENDING",
                "The original installation must be recovered first",
            ));
        }
        let (_, prior) = load_installed(&root, &sp, &m)?;
        update_plan(&m, &root, &prior)?.0
    };
    ev.emit(json!({"event":"result","command":"check","patchId":m.patch_id,"compatible":mismatches.is_empty(),"update":true,"mismatches":mismatches}));
    if mismatches.is_empty() {
        Ok(())
    } else {
        Err(Error::Incompatible { mismatches })
    }
}

pub fn apply_update(
    manifest: &Path,
    game: &Path,
    payload: &Path,
    ev: &mut Events,
    opts: ApplyOptions,
) -> Result<(), Error> {
    let m = Manifest::load(manifest)?;
    let root = Root::open(game)?;
    guard_state(&root)?;
    let sp = state_paths(&root, &m.patch_id);
    if !has_receipt(&sp)? {
        return apply(manifest, game, payload, ev, opts);
    }
    let _lock = lock_install(&sp)?;
    let mismatches = anchor_mismatches(&m, &root)?;
    if !mismatches.is_empty() {
        return Err(Error::Incompatible { mismatches });
    }
    recover(&root, &sp, ev, &opts)?;
    let (receipt, prior) = load_installed(&root, &sp, &m)?;
    let (mismatches, plan) = update_plan(&m, &root, &prior)?;
    if !mismatches.is_empty() {
        return Err(Error::Incompatible { mismatches });
    }

    let proot = Root::open(payload)?;
    let payloads = plan
        .iter()
        .map(|p| proot.resolve_existing_file(&p.op.payload))
        .collect::<Result<Vec<_>, _>>()?;
    dry_run(&plan, &payloads, ev)?;

    let unchanged = receipt.name == m.name
        && receipt.version == m.version
        && plan.len() == prior.len()
        && plan.iter().all(|p| {
            prior.get(&path_key(&p.target)).is_some_and(|old| {
                old.file.after == p.op.target_hash
                    && old.file.before == p.op.source_hash
                    && old.file.op == p.op.op
            })
        });
    if !unchanged {
        let base = update_dir(&sp);
        fs::create_dir(&base).map_err(|e| ioe(&base, e))?;
        let result = run_update(&m, &root, &sp, receipt, &prior, &plan, &payloads, ev, &opts);
        #[cfg(any(test, feature = "fault-injection"))]
        if matches!(&result, Err(Error::Crashed)) {
            return result;
        }
        let committed = recover(&root, &sp, ev, &opts)?;
        if !committed {
            result?;
            return Err(Error::invalid(
                "UPDATE_FAILED",
                "The replacement receipt was not committed",
            ));
        }
    }
    ev.emit(
        json!({"event":"result","command":"apply","ok":true,"patchId":m.patch_id,"files":plan.len(),
        "action":if unchanged {"already-installed"} else {"updated"}}),
    );
    Ok(())
}

fn copy_verified(source: &Path, target: &Path, hash: &str) -> Result<(), Error> {
    let mut input = File::open(source).map_err(|e| ioe(source, e))?;
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map_err(|e| ioe(target, e))?;
    io::copy(&mut input, &mut output).map_err(|e| ioe(target, e))?;
    output.sync_all().map_err(|e| ioe(target, e))?;
    if sha256_file(target).map_err(|e| ioe(target, e))? != hash {
        return Err(Error::invalid(
            "BACKUP_MISMATCH",
            format!("{}: backup hash does not match", display(source)),
        ));
    }
    fsync_parent(target);
    Ok(())
}

struct UpdateTx<'a> {
    root: &'a Root,
    base: PathBuf,
    journal: Journal,
    created_dirs: Vec<String>,
    writes: usize,
}

impl UpdateTx<'_> {
    fn change(
        &mut self,
        path: &str,
        before: Option<&str>,
        after: Option<&str>,
        op: OpKind,
        fill: impl FnOnce(&mut BufWriter<&File>) -> io::Result<()>,
        opts: &ApplyOptions,
    ) -> Result<(), Error> {
        let r = self.root.resolve_target(path)?;
        let actual = sha256_if_exists(&r.path).map_err(|e| ioe(&r.path, e))?;
        if actual.as_deref() != before {
            return Err(Error::invalid(
                "UPDATE_CONFLICT",
                format!("{path}: changed during update"),
            ));
        }
        if before == after {
            return Ok(());
        }

        let i = self.writes;
        self.writes += 1;
        fault_point!(opts, Point::BeforeOp(i));
        if let Some(hash) = before {
            let backup = format!("files/{:04}", i + 1);
            copy_verified(&r.path, &self.base.join(&backup), hash)?;
            self.journal.append(&Entry::Backup {
                path: path.into(),
                file: backup,
                hash: hash.into(),
            })?;
        }
        if before.is_none() {
            self.root.create_parents(path, |dir| {
                self.journal.append(&Entry::Mkdir { path: dir.into() })?;
                if !self.created_dirs.iter().any(|existing| existing == dir) {
                    self.created_dirs.push(dir.into());
                }
                Ok(())
            })?;
        }
        let target = self.root.resolve_target(path)?.path;
        self.journal.append(&Entry::Write {
            op,
            path: path.into(),
            before: before.map(str::to_owned),
            after: after.map(str::to_owned),
        })?;
        let tmp = if let Some(hash) = after {
            let tmp = write_tmp(&target, fill)?;
            verify_tmp(&tmp, hash, path)?;
            Some(tmp)
        } else {
            None
        };
        if sha256_if_exists(&target)
            .map_err(|e| ioe(&target, e))?
            .as_deref()
            != before
        {
            return Err(Error::invalid(
                "UPDATE_CONFLICT",
                format!("{path}: changed before replacement"),
            ));
        }
        fault_point!(opts, Point::BeforeRename(i));
        if let Some(tmp) = tmp {
            rename_into(&tmp, &target)?;
        } else {
            fs::remove_file(&target).map_err(|e| ioe(&target, e))?;
            fsync_parent(&target);
        }
        fault_point!(opts, Point::AfterRename(i));
        Ok(())
    }
}

#[allow(clippy::too_many_arguments)]
fn run_update(
    m: &Manifest,
    root: &Root,
    sp: &StatePaths,
    receipt: Receipt,
    prior: &HashMap<String, PriorFile>,
    plan: &[Planned],
    payloads: &[PathBuf],
    ev: &mut Events,
    opts: &ApplyOptions,
) -> Result<(), Error> {
    let base = update_dir(sp);
    let mut journal = Journal::create(&base.join("journal.jsonl"))?;
    journal.append(&Entry::Update {
        previous_receipt: sha256_file(&sp.receipt).map_err(|e| ioe(&sp.receipt, e))?,
    })?;
    fsync_parent(&base.join("journal.jsonl"));
    fsync_parent(&base);
    ensure_private_dir(&base.join("files"))?;
    ensure_private_dir(&sp.backup.join("files"))?;
    let mut tx = UpdateTx {
        root,
        base,
        journal,
        created_dirs: receipt.created_dirs,
        writes: 0,
    };
    let mut files = Vec::with_capacity(plan.len());
    let mut retained = HashSet::new();
    let mut number = 1u32;

    for (p, payload) in plan.iter().zip(payloads) {
        let key = path_key(&p.target);
        let old = prior.get(&key);
        let path = old.map_or(p.op.path.as_str(), |old| old.file.path.as_str());
        retained.insert(path);
        let before = old
            .map(|o| o.file.after.as_str())
            .or(p.op.source_hash.as_deref());
        let mut backup = old.and_then(|o| o.file.backup.clone());
        if let (None, Some(source), Some(hash)) = (&backup, &p.source, &p.op.source_hash) {
            let (name, destination) = loop {
                let name = format!("files/{number:04}");
                number += 1;
                let destination = sp.backup.join(&name);
                match fs::symlink_metadata(&destination) {
                    Err(e) if e.kind() == io::ErrorKind::NotFound => break (name, destination),
                    Ok(_) => continue,
                    Err(e) => return Err(ioe(&destination, e)),
                }
            };
            tx.journal.append(&Entry::Original { file: name.clone() })?;
            copy_verified(source, &destination, hash)?;
            backup = Some(name);
        }
        let source = backup.as_ref().map(|b| sp.backup.join(b));
        ev.emit(json!({"event":"progress","phase":"update","path":path}));
        tx.change(
            path,
            before,
            Some(&p.op.target_hash),
            p.op.op,
            |out| write_payload(p, source.as_deref(), payload, out),
            opts,
        )?;
        files.push(ReceiptFile {
            op: p.op.op,
            path: path.into(),
            before: p.op.source_hash.clone(),
            after: p.op.target_hash.clone(),
            backup,
        });
    }
    for file in receipt
        .files
        .iter()
        .filter(|f| !retained.contains(f.path.as_str()))
    {
        let target = root.resolve_target(&file.path)?;
        let old = &prior[&path_key(&target.path)];
        tx.change(
            &file.path,
            Some(&file.after),
            file.before.as_deref(),
            file.op,
            |out| {
                let source = old
                    .original
                    .as_ref()
                    .expect("a removed diff has a verified original");
                io::copy(&mut File::open(source)?, out).map(|_| ())
            },
            opts,
        )?;
    }

    fault_point!(opts, Point::FinalVerify);
    for file in &files {
        let target = root.resolve_target(&file.path)?.path;
        if sha256_if_exists(&target)
            .map_err(|e| ioe(&target, e))?
            .as_deref()
            != Some(&file.after)
        {
            return Err(Error::invalid(
                "UPDATE_CONFLICT",
                format!("{}: changed before commit", file.path),
            ));
        }
    }
    let next = Receipt {
        name: m.name.clone(),
        version: m.version.clone(),
        installed_at: now_rfc3339(),
        files,
        created_dirs: tx.created_dirs,
        ..receipt
    };
    let bytes =
        serde_json::to_vec_pretty(&next).map_err(|e| Error::invalid("IO_ERROR", e.to_string()))?;
    let next_hash = sha256_bytes(&bytes);
    fault_point!(opts, Point::BeforeReceipt);
    tx.journal.append(&Entry::Publish {
        receipt: next_hash.clone(),
    })?;
    let tmp = write_tmp(&sp.receipt, |out| out.write_all(&bytes))?;
    verify_tmp(&tmp, &next_hash, "install receipt")?;
    rename_into(&tmp, &sp.receipt)?;
    fault_point!(opts, Point::AfterReceipt);
    Ok(())
}

/// Returns true if recovery found that the new receipt had already been committed.
fn recover(
    root: &Root,
    sp: &StatePaths,
    ev: &mut Events,
    opts: &ApplyOptions,
) -> Result<bool, Error> {
    let base = update_dir(sp);
    if !is_private_dir(&base)? {
        return Ok(false);
    }
    let result = recover_inner(root, sp, &base, ev, opts);
    result.map_err(|error| Error::RollbackFailed {
        code: "UPDATE_ROLLBACK_FAILED",
        message: error.message(),
        backup_dir: display(&base),
    })
}

fn recover_inner(
    root: &Root,
    sp: &StatePaths,
    base: &Path,
    ev: &mut Events,
    opts: &ApplyOptions,
) -> Result<bool, Error> {
    let journal_path = base.join("journal.jsonl");
    if fs::symlink_metadata(&journal_path).is_ok() {
        plain_file(&journal_path)?;
    }
    let entries = journal::read(&journal_path)?;
    let mut committed = false;
    if let Some(Entry::Update { previous_receipt }) = entries.first() {
        plain_file(&sp.receipt)?;
        let current = sha256_file(&sp.receipt).map_err(|e| ioe(&sp.receipt, e))?;
        committed = entries
            .iter()
            .any(|e| matches!(e, Entry::Publish { receipt } if receipt == &current));
        if !committed && !entries.contains(&Entry::RolledBack) {
            if &current != previous_receipt {
                return Err(Error::invalid(
                    "CORRUPT_STATE",
                    "The installed receipt changed during update",
                ));
            }
            let receipt = Receipt::load(&sp.receipt)?;
            let original_names: HashSet<_> = receipt
                .files
                .iter()
                .filter_map(|f| f.backup.as_deref())
                .collect();
            if entries.iter().any(|entry| matches!(entry, Entry::Original { file } if original_names.contains(file.as_str()))) {
                return Err(Error::invalid("CORRUPT_STATE", "Update journal references an existing original backup"));
            }
            is_private_dir(&base.join("files"))?;
            #[cfg(any(test, feature = "fault-injection"))]
            let mut undone = 0;
            for entry in entries.iter().rev() {
                match entry {
                    Entry::Write {
                        path,
                        before,
                        after,
                        ..
                    } => {
                        ev.emit(json!({"event":"progress","phase":"rollback-update","path":path}));
                        fault_point!(opts, Point::RollbackUndo(undone));
                        undo_write(
                            root,
                            base,
                            &entries,
                            path,
                            before.as_deref(),
                            after.as_deref(),
                        )?;
                        #[cfg(any(test, feature = "fault-injection"))]
                        {
                            undone += 1;
                        }
                    }
                    Entry::Mkdir { path } => {
                        remove_empty_dir(&root.path().join(path));
                    }
                    Entry::Original { file } if is_private_dir(&sp.backup.join("files"))? => {
                        let path = sp.backup.join(file);
                        match fs::remove_file(&path) {
                            Ok(()) => fsync_parent(&path),
                            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
                            Err(e) => return Err(ioe(&path, e)),
                        }
                    }
                    _ => {}
                }
            }
            remove_tmp(&sp.receipt)?;
            Journal::open_append(&journal_path)?.append(&Entry::RolledBack)?;
        }
    } else if !entries.is_empty() {
        return Err(Error::invalid(
            "CORRUPT_STATE",
            "Missing update journal header",
        ));
    }
    fs::remove_dir_all(base).map_err(|e| ioe(base, e))?;
    fsync_parent(base);
    Ok(committed)
}

pub(super) fn rollback_update(root: &Root, id: &str, ev: &mut Events) -> Result<bool, Error> {
    guard_state(root)?;
    let sp = state_paths(root, id);
    if !is_private_dir(&sp.backup_base)?
        || !is_private_dir(&sp.backup)?
        || !is_private_dir(&update_dir(&sp))?
    {
        return Ok(false);
    }
    let _lock = lock_install(&sp)?;
    let committed = recover(root, &sp, ev, &ApplyOptions::default())?;
    ev.emit(
        json!({"event":"result","command":"rollback","ok":true,"patchId":id,
        "action":if committed {"already-updated"} else {"rolled-back-update"}}),
    );
    Ok(true)
}

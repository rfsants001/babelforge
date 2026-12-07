//! T-028: fault injection at every named point of apply / rollback / uninstall (SECURITY T2).
//! Needs the `fault-injection` feature (enabled for tests through the self dev-dependency).

mod common;

use bf_patcher::fault::{FaultPlan, Point};
use bf_patcher::ops::{self, ApplyOptions};
use common::*;
use std::fs;
use std::path::Path;

/// Every point reachable in `apply` for the 2-operation fixture (diff + add).
const APPLY_POINTS: &[Point] = &[
    Point::AfterBackup,
    Point::BeforeOp(0),
    Point::BeforeOp(1),
    Point::BeforeRename(0),
    Point::BeforeRename(1),
    Point::AfterRename(0),
    Point::AfterRename(1),
    Point::FinalVerify,
    Point::BeforeReceipt,
    Point::AfterReceipt,
];

fn opts(plan: FaultPlan) -> ApplyOptions {
    ApplyOptions { faults: plan }
}

fn rollback_with(fx: &Fx, plan: FaultPlan) -> Run {
    with_ev(|ev| ops::rollback_with_faults(&fx.game, PATCH_ID, ev, &opts(plan)))
}

fn uninstall_with(fx: &Fx, plan: FaultPlan) -> Run {
    with_ev(|ev| ops::uninstall_with_faults(&fx.game, PATCH_ID, ev, &opts(plan)))
}

fn rollback(fx: &Fx) -> Run {
    with_ev(|ev| ops::rollback(&fx.game, PATCH_ID, ev))
}

fn find_tmp(dir: &Path, out: &mut Vec<String>) {
    for e in fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if fs::symlink_metadata(&p).unwrap().is_dir() {
            find_tmp(&p, out);
        } else if p.to_string_lossy().ends_with(".bf-tmp") {
            out.push(p.to_string_lossy().into_owned());
        }
    }
}

/// Byte-for-byte baseline: same file list, same SHA-256 of every file, same directories,
/// no `.bf-tmp` leftovers and no state dir.
fn assert_pristine(fx: &Fx, before: &Snap, ctx: &str) {
    let now = snapshot(&fx.game);
    assert_eq!(keys(&now), keys(before), "{ctx}: file list/hashes differ");
    assert_eq!(&now, before, "{ctx}: tree differs");
    let mut tmps = Vec::new();
    find_tmp(&fx.game, &mut tmps);
    assert!(tmps.is_empty(), "{ctx}: leftover .bf-tmp: {tmps:?}");
    assert!(
        !fx.game.join(".babelforge").exists(),
        "{ctx}: state dir left behind"
    );
}

type Snap = std::collections::BTreeMap<String, Option<Vec<u8>>>;

#[test]
fn fail_at_every_apply_point_rolls_back_to_baseline_with_exit_20() {
    for (n, point) in APPLY_POINTS.iter().enumerate() {
        let fx = fixture(&format!("fail{n}"));
        let before = snapshot(&fx.game);
        let r = apply(&fx, opts(FaultPlan::default().fail_at(*point)));
        let ctx = format!("{point:?}");
        assert_eq!(code(&r), 20, "{ctx}: {}", r.out);
        assert_eq!(err_code(&r), "INJECTED_FAULT", "{ctx}");
        assert!(r.out.contains("rolled back"), "{ctx}: {}", r.out);
        assert_pristine(&fx, &before, &ctx);

        // the folder is healthy: a clean install works afterwards
        assert_eq!(code(&apply(&fx, ApplyOptions::default())), 0, "{ctx}");
        assert_eq!(fs::read(fx.game.join("data/strings.json")).unwrap(), PT);
    }
}

#[test]
fn crash_at_every_apply_point_then_rollback_twice_restores_baseline() {
    for (n, point) in APPLY_POINTS.iter().enumerate() {
        let fx = fixture(&format!("crash{n}"));
        let before = snapshot(&fx.game);
        let ctx = format!("{point:?}");
        let r = apply(&fx, opts(FaultPlan::default().crash_at(*point)));
        assert_eq!(err_code(&r), "CRASHED", "{ctx}: {}", r.out);
        // a crash does NOT roll back: the transaction state is still on disk
        assert!(fx.game.join(".babelforge").exists(), "{ctx}");
        if matches!(point, Point::BeforeRename(_)) {
            let mut tmps = Vec::new();
            find_tmp(&fx.game, &mut tmps);
            assert_eq!(
                tmps.len(),
                1,
                "{ctx}: crash must leave the .bf-tmp: {tmps:?}"
            );
        }
        let s = with_ev(|ev| ops::status(&fx.game, ev));
        assert!(s.out.contains("interrupted"), "{ctx}: {}", s.out);

        let r1 = rollback(&fx);
        assert_eq!(code(&r1), 0, "{ctx}: {}", r1.out);
        assert!(r1.out.contains("rolled-back"), "{ctx}");
        assert_pristine(&fx, &before, &format!("{ctx} after rollback #1"));

        let r2 = rollback(&fx);
        assert_eq!(code(&r2), 0, "{ctx}: {}", r2.out);
        assert!(r2.out.contains("nothing-to-do"), "{ctx}");
        assert_pristine(&fx, &before, &format!("{ctx} after rollback #2"));

        assert_eq!(code(&apply(&fx, ApplyOptions::default())), 0, "{ctx}");
    }
}

#[test]
fn rollback_after_crash_with_missing_tmp_and_dirs_is_still_exact() {
    // crash after the add op created `data/pt-BR/`: rollback must remove the new directory too
    let fx = fixture("crashdirs");
    let before = snapshot(&fx.game);
    let r = apply(
        &fx,
        opts(FaultPlan::default().crash_at(Point::AfterRename(1))),
    );
    assert_eq!(err_code(&r), "CRASHED");
    assert!(fx.game.join("data/pt-BR/extra.txt").is_file());
    assert_eq!(code(&rollback(&fx)), 0);
    assert_pristine(&fx, &before, "AfterRename(1)");
    assert!(!fx.game.join("data/pt-BR").exists());
}

#[test]
fn failure_during_rollback_exits_30_with_backup_path_and_backup_intact() {
    // apply fails after the diff op was written, and undoing it fails: exit 30
    for undo in 0..2usize {
        let fx = fixture(&format!("rbfail{undo}"));
        let before = snapshot(&fx.game);
        let backup = fx.game.join(".babelforge/backup").join(PATCH_ID);
        let r = apply(
            &fx,
            opts(
                FaultPlan::default()
                    .fail_at(Point::BeforeRename(1))
                    .fail_at(Point::RollbackUndo(undo)),
            ),
        );
        let ctx = format!("RollbackUndo({undo})");
        assert_eq!(code(&r), 30, "{ctx}: {}", r.out);
        assert_eq!(err_code(&r), "ROLLBACK_FAILED", "{ctx}");
        let last: serde_json::Value = serde_json::from_str(r.out.lines().last().unwrap()).unwrap();
        let reported = last["backupDir"].as_str().expect("backupDir in output");
        assert_eq!(Path::new(reported), backup, "{ctx}");
        assert!(
            last["message"].as_str().unwrap().contains(reported),
            "{ctx}: manual restore hint must name the backup dir"
        );

        // backup + journal intact and still hash-correct
        assert_eq!(
            sha(&fs::read(backup.join("files/0001")).unwrap()),
            sha(EN),
            "{ctx}: backup copy must be the pristine original"
        );
        assert!(backup.join("journal.jsonl").is_file(), "{ctx}");

        // a later, healthy rollback recovers everything
        let r1 = rollback(&fx);
        assert_eq!(code(&r1), 0, "{ctx}: {}", r1.out);
        assert_pristine(&fx, &before, &format!("{ctx} recovery #1"));
        let r2 = rollback(&fx);
        assert!(r2.out.contains("nothing-to-do"));
        assert_pristine(&fx, &before, &format!("{ctx} recovery #2"));
    }
}

#[test]
fn rollback_interrupted_by_fault_can_be_resumed_twice() {
    let fx = fixture("rbresume");
    let before = snapshot(&fx.game);
    let r = apply(
        &fx,
        opts(FaultPlan::default().crash_at(Point::AfterReceipt)),
    );
    assert_eq!(err_code(&r), "CRASHED");
    let backup = fx.game.join(".babelforge/backup").join(PATCH_ID);

    let r1 = rollback_with(&fx, FaultPlan::default().fail_at(Point::RollbackUndo(0)));
    assert_eq!(code(&r1), 30, "{}", r1.out);
    assert!(r1
        .out
        .contains(&*backup.to_string_lossy().replace('\\', "\\\\")));
    assert_eq!(sha(&fs::read(backup.join("files/0001")).unwrap()), sha(EN));

    let r2 = rollback_with(&fx, FaultPlan::default().fail_at(Point::RollbackUndo(1)));
    assert_eq!(code(&r2), 30, "{}", r2.out);

    assert_eq!(code(&rollback(&fx)), 0);
    assert_pristine(&fx, &before, "resumed rollback");
    assert!(rollback(&fx).out.contains("nothing-to-do"));
    assert_pristine(&fx, &before, "resumed rollback #2");
}

#[test]
fn failure_during_uninstall_exits_30_keeps_backup_and_rerun_restores_baseline() {
    for i in 0..2usize {
        let fx = fixture(&format!("unfail{i}"));
        let before = snapshot(&fx.game);
        assert_eq!(code(&apply(&fx, ApplyOptions::default())), 0);
        let backup = fx.game.join(".babelforge/backup").join(PATCH_ID);

        let r = uninstall_with(
            &fx,
            FaultPlan::default().fail_at(Point::UninstallRestore(i)),
        );
        let ctx = format!("UninstallRestore({i})");
        assert_eq!(code(&r), 30, "{ctx}: {}", r.out);
        assert_eq!(err_code(&r), "UNINSTALL_FAILED", "{ctx}");
        let last: serde_json::Value = serde_json::from_str(r.out.lines().last().unwrap()).unwrap();
        assert_eq!(
            Path::new(last["backupDir"].as_str().unwrap()),
            backup,
            "{ctx}"
        );
        assert_eq!(sha(&fs::read(backup.join("files/0001")).unwrap()), sha(EN));
        assert!(fx
            .game
            .join(".babelforge/receipts")
            .join(PATCH_ID)
            .join("install-receipt.json")
            .is_file());

        // re-running uninstall completes; a third run is a clean "not installed" error
        let u = with_ev(|ev| ops::uninstall(&fx.game, PATCH_ID, ev));
        assert_eq!(code(&u), 0, "{ctx}: {}", u.out);
        assert_pristine(&fx, &before, &ctx);
        let u2 = with_ev(|ev| ops::uninstall(&fx.game, PATCH_ID, ev));
        assert_eq!(err_code(&u2), "NO_RECEIPT");
        assert_pristine(&fx, &before, &format!("{ctx} second uninstall"));
    }
}

#[test]
fn no_fault_plan_is_a_noop() {
    let fx = fixture("noplan");
    let before = snapshot(&fx.game);
    assert_eq!(code(&apply(&fx, opts(FaultPlan::default()))), 0);
    let u = uninstall_with(&fx, FaultPlan::default());
    assert_eq!(code(&u), 0, "{}", u.out);
    assert_pristine(&fx, &before, "install+uninstall");
}

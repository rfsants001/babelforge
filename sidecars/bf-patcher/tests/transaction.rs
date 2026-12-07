mod common;

use bf_patcher::fault::{FaultPlan, Point};
use bf_patcher::ops::{self, ApplyOptions};
use common::*;
use std::fs;

#[test]
fn happy_path_apply_status_uninstall() {
    let fx = fixture("happy");
    let before = snapshot(&fx.game);

    let r = apply(&fx, ApplyOptions::default());
    assert_eq!(code(&r), 0, "{}", r.out);
    assert_eq!(fs::read(fx.game.join("data/strings.json")).unwrap(), PT);
    assert_eq!(
        fs::read(fx.game.join("data/pt-BR/extra.txt")).unwrap(),
        EXTRA
    );
    assert!(!fx.game.join("data/strings.json.bf-tmp").exists());
    let receipt = fx
        .game
        .join(".babelforge/receipts")
        .join(PATCH_ID)
        .join("install-receipt.json");
    assert!(receipt.is_file());
    let journal = fs::read_to_string(
        fx.game
            .join(".babelforge/backup")
            .join(PATCH_ID)
            .join("journal.jsonl"),
    )
    .unwrap();
    assert!(
        journal.trim_end().ends_with(r#"{"t":"committed"}"#),
        "{journal}"
    );
    assert!(r
        .out
        .lines()
        .all(|l| serde_json::from_str::<serde_json::Value>(l).is_ok()));
    assert!(r
        .out
        .lines()
        .last()
        .unwrap()
        .contains(r#""event":"result""#));

    let s = with_ev(|ev| ops::status(&fx.game, ev));
    assert_eq!(code(&s), 0);
    let v: serde_json::Value = serde_json::from_str(s.out.trim()).unwrap();
    assert_eq!(v["installed"][0]["patchId"], PATCH_ID);
    assert_eq!(v["installed"][0]["files"], 2);
    assert_eq!(v["pending"].as_array().unwrap().len(), 0);

    // installing twice is refused without touching anything
    let mid = snapshot(&fx.game);
    let again = apply(&fx, ApplyOptions::default());
    assert_eq!(code(&again), 10);
    assert!(again.out.contains("already-installed"));
    assert_eq!(snapshot(&fx.game), mid);

    let u = with_ev(|ev| ops::uninstall(&fx.game, PATCH_ID, ev));
    assert_eq!(code(&u), 0, "{}", u.out);
    assert_eq!(
        snapshot(&fx.game),
        before,
        "uninstall must restore byte for byte"
    );

    let s = with_ev(|ev| ops::status(&fx.game, ev));
    let v: serde_json::Value = serde_json::from_str(s.out.trim()).unwrap();
    assert_eq!(v["installed"].as_array().unwrap().len(), 0);
}

#[test]
fn wrong_game_version_exits_10_and_touches_nothing() {
    let fx = fixture("wrongver");
    fs::write(
        fx.game.join("data/strings.json"),
        b"{\"other\":\"version\"}",
    )
    .unwrap();
    let before = snapshot(&fx.game);
    let r = apply(&fx, ApplyOptions::default());
    assert_eq!(code(&r), 10, "{}", r.out);
    assert!(r.out.contains("source-hash"));
    assert_eq!(snapshot(&fx.game), before);

    // wrong anchor also → 10
    let fx = fixture("wronganchor");
    fs::write(fx.game.join("game.exe"), b"MZ v2").unwrap();
    let before = snapshot(&fx.game);
    let r = with_ev(|ev| ops::check(&fx.manifest, &fx.game, ev));
    assert_eq!(code(&r), 10);
    assert!(r.out.contains("anchor-hash"));
    let r = apply(&fx, ApplyOptions::default());
    assert_eq!(code(&r), 10);
    assert_eq!(snapshot(&fx.game), before);
}

#[test]
fn add_target_already_existing_is_incompatible() {
    let fx = fixture("addexists");
    fs::create_dir_all(fx.game.join("data/pt-BR")).unwrap();
    fs::write(fx.game.join("data/pt-BR/extra.txt"), b"user file").unwrap();
    let before = snapshot(&fx.game);
    let r = apply(&fx, ApplyOptions::default());
    assert_eq!(code(&r), 10);
    assert!(r.out.contains("\"exists\""));
    assert_eq!(snapshot(&fx.game), before);
}

#[test]
fn corrupt_payload_is_rejected_before_writing() {
    let fx = fixture("badpayload");
    let mut pat = PAT.to_vec();
    pat.truncate(pat.len() / 2);
    fs::write(fx.pkg.join("payload/0001.pat"), pat).unwrap();
    let before = snapshot(&fx.game);
    let r = apply(&fx, ApplyOptions::default());
    assert_eq!(code(&r), 20);
    assert_eq!(err_code(&r), "PAYLOAD_INVALID");
    assert_eq!(snapshot(&fx.game), before);
}

#[test]
fn failure_midway_rolls_back_to_original() {
    let fx = fixture("fault");
    let before = snapshot(&fx.game);
    let r = apply(
        &fx,
        ApplyOptions {
            faults: FaultPlan::default().fail_at(Point::BeforeOp(1)),
        },
    );
    assert_eq!(code(&r), 20, "{}", r.out);
    assert!(r.out.contains("rolled back"));
    assert_eq!(snapshot(&fx.game), before);
}

#[test]
fn crash_midway_then_rollback_twice_is_idempotent() {
    for (crash_at, point) in [
        (0usize, Point::BeforeOp(0)),
        (1, Point::BeforeOp(1)),
        (2, Point::BeforeReceipt),
    ] {
        let fx = fixture(&format!("crash{crash_at}"));
        let before = snapshot(&fx.game);
        let r = apply(
            &fx,
            ApplyOptions {
                faults: FaultPlan::default().crash_at(point),
            },
        );
        assert_eq!(err_code(&r), "CRASHED");
        if crash_at >= 1 {
            assert_eq!(fs::read(fx.game.join("data/strings.json")).unwrap(), PT);
        }
        // leftover temp file from a crash in the middle of a write
        fs::write(fx.game.join("data/strings.json.bf-tmp"), b"partial").unwrap();

        let s = with_ev(|ev| ops::status(&fx.game, ev));
        assert!(s.out.contains("interrupted"), "{}", s.out);
        let c = with_ev(|ev| ops::check(&fx.manifest, &fx.game, ev));
        assert_eq!(code(&c), 10);
        assert!(c.out.contains("pending-transaction"));
        let u = with_ev(|ev| ops::uninstall(&fx.game, PATCH_ID, ev));
        assert_eq!(err_code(&u), "NO_RECEIPT");

        let r1 = with_ev(|ev| ops::rollback(&fx.game, PATCH_ID, ev));
        assert_eq!(code(&r1), 0, "{}", r1.out);
        assert!(r1.out.contains("rolled-back"));
        let after1 = snapshot(&fx.game);
        assert_eq!(keys(&after1), keys(&before));
        let r2 = with_ev(|ev| ops::rollback(&fx.game, PATCH_ID, ev));
        assert_eq!(code(&r2), 0);
        assert!(r2.out.contains("nothing-to-do"));
        assert_eq!(snapshot(&fx.game), after1);

        // and the patch can be installed cleanly afterwards
        assert_eq!(code(&apply(&fx, ApplyOptions::default())), 0);
    }
}

#[test]
fn crash_after_receipt_before_commit_rolls_back_receipt_too() {
    let fx = fixture("crashjournal");
    let before = snapshot(&fx.game);
    assert_eq!(code(&apply(&fx, ApplyOptions::default())), 0);
    // simulate the crash window: receipt written, "committed" line torn
    let j = fx
        .game
        .join(".babelforge/backup")
        .join(PATCH_ID)
        .join("journal.jsonl");
    let s = fs::read_to_string(&j).unwrap();
    let cut = s.trim_end().rfind('\n').unwrap() + 1;
    fs::write(&j, format!("{}{{\"t\":\"comm", &s[..cut])).unwrap();
    let r = with_ev(|ev| ops::rollback(&fx.game, PATCH_ID, ev));
    assert_eq!(code(&r), 0, "{}", r.out);
    assert_eq!(snapshot(&fx.game), before);
}

#[test]
fn rollback_refuses_committed_install() {
    let fx = fixture("committed");
    assert_eq!(code(&apply(&fx, ApplyOptions::default())), 0);
    let r = with_ev(|ev| ops::rollback(&fx.game, PATCH_ID, ev));
    assert_eq!(err_code(&r), "COMMITTED");
    assert_eq!(fs::read(fx.game.join("data/strings.json")).unwrap(), PT);
}

#[test]
fn uninstall_without_receipt_explains() {
    let fx = fixture("noreceipt");
    let r = with_ev(|ev| ops::uninstall(&fx.game, PATCH_ID, ev));
    assert_eq!(code(&r), 20);
    assert_eq!(err_code(&r), "NO_RECEIPT");
    assert!(r.out.contains("not installed"));
    let r = with_ev(|ev| ops::uninstall(&fx.game, "../../etc", ev));
    assert_eq!(err_code(&r), "BAD_PATCH_ID");
}

#[test]
fn uninstall_skips_files_modified_after_install() {
    let fx = fixture("modified");
    assert_eq!(code(&apply(&fx, ApplyOptions::default())), 0);
    fs::write(fx.game.join("data/strings.json"), b"updated by the store").unwrap();
    let r = with_ev(|ev| ops::uninstall(&fx.game, PATCH_ID, ev));
    assert_eq!(code(&r), 0, "{}", r.out);
    assert!(r.out.contains("SKIPPED_MODIFIED"));
    assert_eq!(
        fs::read(fx.game.join("data/strings.json")).unwrap(),
        b"updated by the store"
    );
    assert!(!fx.game.join("data/pt-BR").exists());
    assert!(!fx.game.join(".babelforge").exists());
}

#[test]
fn uninstall_detects_corrupt_backup() {
    let fx = fixture("corruptbackup");
    assert_eq!(code(&apply(&fx, ApplyOptions::default())), 0);
    let bk = fx
        .game
        .join(".babelforge/backup")
        .join(PATCH_ID)
        .join("files/0001");
    fs::write(&bk, b"tampered").unwrap();
    let r = with_ev(|ev| ops::uninstall(&fx.game, PATCH_ID, ev));
    assert_eq!(code(&r), 30, "{}", r.out);
    assert!(r.out.contains("backupDir"));
    assert_eq!(
        fs::read(fx.game.join("data/strings.json")).unwrap(),
        PT,
        "never restore unverified bytes"
    );
}

#[test]
fn locate_validates_given_dir() {
    let fx = fixture("locate");
    let r = with_ev(|ev| bf_patcher::locate::locate(&fx.manifest, Some(&fx.game), ev));
    assert_eq!(code(&r), 0);
    assert!(r.out.contains("STRATEGY_NOT_IMPLEMENTED"));
    let last: serde_json::Value = serde_json::from_str(r.out.lines().last().unwrap()).unwrap();
    assert_eq!(last["candidates"].as_array().unwrap().len(), 1);
    let r = with_ev(|ev| bf_patcher::locate::locate(&fx.manifest, Some(&fx.pkg), ev));
    let last: serde_json::Value = serde_json::from_str(r.out.lines().last().unwrap()).unwrap();
    assert_eq!(last["candidates"].as_array().unwrap().len(), 0);
}

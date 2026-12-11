mod common;
use bf_patcher::fault::{FaultPlan, Point};
use bf_patcher::ops::{self, ApplyOptions};
use common::*;
use serde_json::json;
use std::{fs, path::Path};

const REVISED: &[u8] = b"revised synthetic translation";

fn literal_patch(content: &[u8]) -> Vec<u8> {
    let mut patch = b"VPAT".to_vec();
    patch.extend_from_slice(&0x8000_0001u32.to_le_bytes());
    patch.extend_from_slice(&1u32.to_le_bytes());
    patch.extend_from_slice(&[0; 32]);
    patch.extend_from_slice(&((content.len() + 2) as u32).to_le_bytes());
    patch.extend([5, content.len().try_into().unwrap()]);
    patch.extend_from_slice(content);
    patch
}

fn diff(path: &str, payload: &str, target: &[u8]) -> serde_json::Value {
    json!({"op":"diff","path":path,"sourceHash":sha(EN),"targetHash":sha(target),"payload":payload})
}

fn prepared(tag: &str) -> (Fx, Vec<(String, Option<String>)>) {
    let fx = fixture_with(
        tag,
        vec![
            op_diff(),
            op_add(),
            diff("data/retired.json", "payload/0001.pat", PT),
        ],
    );
    fs::write(fx.game.join("data/retired.json"), EN).unwrap();
    fs::write(fx.game.join("data/menu.json"), EN).unwrap();
    let baseline = keys(&snapshot(&fx.game));
    let first = apply(&fx, ApplyOptions::default());
    assert_eq!(code(&first), 0, "{}", first.out);
    let mut added = op_add();
    added["path"] = json!("data/new/extra.txt");
    let mut next = manifest_json(vec![
        diff("data/strings.json", "payload/0003.pat", REVISED),
        diff("data/menu.json", "payload/0001.pat", PT),
        added,
    ]);
    next["version"] = json!("1.1.0");
    fs::write(fx.pkg.join("payload/0003.pat"), literal_patch(REVISED)).unwrap();
    write_manifest(&fx.manifest, &next);
    (fx, baseline)
}

fn update(fx: &Fx, faults: FaultPlan) -> Run {
    with_ev(|ev| ops::apply_update(&fx.manifest, &fx.game, &fx.pkg, ev, ApplyOptions { faults }))
}

fn assert_updated(game: &Path) {
    assert_eq!(fs::read(game.join("data/strings.json")).unwrap(), REVISED);
    assert_eq!(fs::read(game.join("data/menu.json")).unwrap(), PT);
    assert_eq!(fs::read(game.join("data/retired.json")).unwrap(), EN);
    assert!(!game.join("data/pt-BR/extra.txt").exists());
    assert_eq!(fs::read(game.join("data/new/extra.txt")).unwrap(), EXTRA);
}

#[test]
fn upgrade_checks_originals_and_uninstalls_to_the_unpatched_game() {
    let (fx, baseline) = prepared("update");
    let checked = with_ev(|ev| ops::check_update(&fx.manifest, &fx.game, ev));
    assert_eq!(code(&checked), 0, "{}", checked.out);
    let run = update(&fx, FaultPlan::default());
    assert_eq!(code(&run), 0, "{}", run.out);
    assert!(run.out.contains("\"action\":\"updated\""));
    assert_updated(&fx.game);
    let installed = snapshot(&fx.game);
    let repeated = update(&fx, FaultPlan::default());
    assert!(
        repeated.out.contains("\"action\":\"already-installed\""),
        "{}",
        repeated.out
    );
    assert_eq!(snapshot(&fx.game), installed);
    let removed = with_ev(|ev| ops::uninstall(&fx.game, PATCH_ID, ev));
    assert_eq!(code(&removed), 0, "{}", removed.out);
    assert_eq!(keys(&snapshot(&fx.game)), baseline);
}

#[test]
fn update_preflight_preserves_modified_files_and_rejects_corrupt_backups_or_payloads() {
    for case in ["changed", "backup", "payload", "anchor"] {
        let (fx, _) = prepared(case);
        let expected = match case {
            "changed" => {
                fs::write(fx.game.join("data/strings.json"), b"modded").unwrap();
                "UPDATE_CONFLICT"
            }
            "backup" => {
                fs::write(
                    fx.game
                        .join(format!(".babelforge/backup/{PATCH_ID}/files/0001")),
                    b"broken",
                )
                .unwrap();
                "BACKUP_CORRUPT"
            }
            "payload" => {
                fs::write(fx.pkg.join("payload/0003.pat"), b"broken").unwrap();
                "PAYLOAD_INVALID"
            }
            _ => {
                fs::write(fx.game.join("game.exe"), b"another game build").unwrap();
                "INCOMPATIBLE"
            }
        };
        let old = snapshot(&fx.game);
        let run = update(&fx, FaultPlan::default());
        assert_eq!(err_code(&run), expected, "{}", run.out);
        assert_eq!(snapshot(&fx.game), old);
    }
}

#[test]
fn interrupted_update_retries_and_precommit_failure_restores_the_previous_translation() {
    for point in [
        Point::BeforeRename(0),
        Point::AfterRename(1),
        Point::AfterRename(2),
        Point::AfterRename(3),
        Point::AfterRename(4),
        Point::BeforeReceipt,
    ] {
        let (fx, _) = prepared("update-recovery");
        let old = snapshot(&fx.game);
        let failed = update(&fx, FaultPlan::default().fail_at(point));
        assert_eq!(
            err_code(&failed),
            "INJECTED_FAULT",
            "{point:?}: {}",
            failed.out
        );
        assert_eq!(snapshot(&fx.game), old, "{point:?}");

        let crashed = update(&fx, FaultPlan::default().crash_at(point));
        assert_eq!(err_code(&crashed), "CRASHED", "{}", crashed.out);
        let pending = with_ev(|ev| ops::check_update(&fx.manifest, &fx.game, ev));
        assert_eq!(code(&pending), 0, "{}", pending.out);
        let retried = update(&fx, FaultPlan::default());
        assert_eq!(code(&retried), 0, "{}", retried.out);
        assert_updated(&fx.game);
    }
}

#[test]
fn retry_keeps_an_update_whose_receipt_was_already_committed() {
    let (fx, _) = prepared("update-committed");
    let crashed = update(&fx, FaultPlan::default().crash_at(Point::AfterReceipt));
    assert_eq!(err_code(&crashed), "CRASHED", "{}", crashed.out);
    assert_updated(&fx.game);
    let retried = update(&fx, FaultPlan::default());
    assert!(
        retried.out.contains("\"action\":\"already-installed\""),
        "{}",
        retried.out
    );
    assert_updated(&fx.game);
}

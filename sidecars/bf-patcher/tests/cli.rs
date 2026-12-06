mod common;

use common::*;
use std::fs;
use std::process::Command;

fn bin() -> Command {
    Command::new(env!("CARGO_BIN_EXE_bf-patcher"))
}

fn json_lines(out: &[u8]) -> Vec<serde_json::Value> {
    String::from_utf8(out.to_vec())
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).expect("stdout must be JSON lines"))
        .collect()
}

#[test]
fn hello_prints_json_line() {
    let out = bin().arg("hello").output().unwrap();
    assert!(out.status.success());
    let s = String::from_utf8(out.stdout).unwrap();
    let expected = format!(
        "{{\"event\":\"hello\",\"name\":\"bf-patcher\",\"version\":\"{}\",\"protocol\":1,\"os\":\"{}\"}}\n",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS
    );
    assert_eq!(s, expected);
}

#[test]
fn cli_end_to_end_exit_codes() {
    let fx = fixture("cli");
    let g = fx.game.to_str().unwrap();
    let m = fx.manifest.to_str().unwrap();
    let p = fx.pkg.to_str().unwrap();

    let out = bin()
        .args(["check", "--manifest", m, "--game", g])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(json_lines(&out.stdout).last().unwrap()["compatible"], true);

    let out = bin()
        .args(["apply", "--manifest", m, "--game", g, "--payload", p])
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stdout)
    );
    assert!(json_lines(&out.stdout)
        .iter()
        .any(|v| v["event"] == "progress"));

    let out = bin().args(["status", "--game", g]).output().unwrap();
    assert_eq!(
        json_lines(&out.stdout)[0]["installed"][0]["patchId"],
        PATCH_ID
    );

    // after install, check reports incompatible (already installed / hashes changed)
    let out = bin()
        .args(["check", "--manifest", m, "--game", g])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(10));

    let out = bin()
        .args(["uninstall", "--game", g, "--patch-id", PATCH_ID])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(fs::read(fx.game.join("data/strings.json")).unwrap(), EN);

    let out = bin()
        .args(["uninstall", "--game", g, "--patch-id", PATCH_ID])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(20));
    assert_eq!(
        json_lines(&out.stdout).last().unwrap()["code"],
        "NO_RECEIPT"
    );

    let out = bin()
        .args(["rollback", "--game", g, "--patch-id", PATCH_ID])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(0));

    fs::write(fx.game.join("data/strings.json"), b"v2").unwrap();
    let out = bin()
        .args(["apply", "--manifest", m, "--game", g, "--payload", p])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(10));
    let last = json_lines(&out.stdout).pop().unwrap();
    assert_eq!(last["code"], "INCOMPATIBLE");
    assert_eq!(last["mismatches"][0]["kind"], "source-hash");
}

#[test]
fn locate_without_game_returns_empty_candidates() {
    let fx = fixture("clilocate");
    let out = bin()
        .args(["locate", "--manifest", fx.manifest.to_str().unwrap()])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(
        json_lines(&out.stdout).last().unwrap()["candidates"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
}

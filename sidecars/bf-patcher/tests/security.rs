mod common;

use bf_patcher::ops::ApplyOptions;
use bf_patcher::vpatch;
use common::*;
use std::fs;
use std::io::Cursor;

const MALICIOUS: &[&str] = &[
    "/etc/passwd",
    "../outside.txt",
    "data/../../outside.txt",
    "./data/strings.json",
    "data/./strings.json",
    "data//strings.json",
    "data\\strings.json",
    "..\\..\\outside.txt",
    "C:/Windows/System32/x.dll",
    "C:x.dll",
    "data/strings.json:evil",
    "data/strings.json::$DATA",
    "CON",
    "data/con.txt",
    "data/NUL",
    "data/Aux.json",
    "data/com1",
    "data/LPT9.dat",
    "data/COM¹",
    "data/strings.json.",
    "data/strings.json ",
    "data /x.txt",
    "data/a<b",
    "data/a>b",
    "data/a\"b",
    "data/a|b",
    "data/a?b",
    "data/a*b",
    "data/a\tb",
    "data/a\u{0}b",
    ".babelforge/receipts/x",
    ".BABELFORGE/backup/x",
    "data/strings.json.bf-tmp",
];

#[test]
fn every_malicious_target_path_is_rejected_without_touching_anything() {
    for (i, p) in MALICIOUS.iter().enumerate() {
        let mut op = op_add();
        op["path"] = serde_json::json!(p);
        let fx = fixture_with(&format!("mal{i}"), vec![op]);
        let before = snapshot(&fx.base);
        let r = apply(&fx, ApplyOptions::default());
        assert_eq!(code(&r), 20, "{p:?}: {}", r.out);
        assert_eq!(err_code(&r), "UNSAFE_PATH", "{p:?}");
        assert_eq!(snapshot(&fx.base), before, "{p:?}");
        assert!(!fx.base.join("outside.txt").exists());
    }
}

#[test]
fn malicious_payload_and_anchor_paths_are_rejected() {
    for p in [
        "../game/game.exe",
        "/etc/passwd",
        "payload\\0001.pat",
        "CON",
    ] {
        let mut op = op_diff();
        op["payload"] = serde_json::json!(p);
        let fx = fixture_with("malpay", vec![op]);
        let r = apply(&fx, ApplyOptions::default());
        assert_eq!(err_code(&r), "UNSAFE_PATH", "{p}");
    }
    let fx = fixture("malanchor");
    let mut m = manifest_json(vec![op_diff()]);
    m["game"]["compatibleBuilds"][0]["anchorFile"] = serde_json::json!("../../etc/passwd");
    write_manifest(&fx.manifest, &m);
    assert_eq!(
        err_code(&apply(&fx, ApplyOptions::default())),
        "UNSAFE_PATH"
    );
}

#[test]
fn case_insensitive_duplicate_targets_are_rejected() {
    let mut a = op_diff();
    a["path"] = serde_json::json!("data/Strings.json");
    let fx = fixture_with("dup", vec![op_diff(), a]);
    let r = apply(&fx, ApplyOptions::default());
    assert_eq!(err_code(&r), "INVALID_MANIFEST");
}

#[test]
fn remove_added_is_not_supported_yet() {
    let mut op = op_add();
    op["op"] = serde_json::json!("remove-added");
    let fx = fixture_with("rmadded", vec![op]);
    assert_eq!(
        err_code(&apply(&fx, ApplyOptions::default())),
        "UNSUPPORTED_OPERATION"
    );
}

#[test]
fn bad_manifest_fields_are_rejected() {
    for (field, val) in [
        ("patchId", serde_json::json!("../../../../x")),
        ("schemaVersion", serde_json::json!(2)),
        ("version", serde_json::json!("1.0")),
    ] {
        let fx = fixture("badfield");
        let mut m = manifest_json(vec![op_diff()]);
        m[field] = val;
        write_manifest(&fx.manifest, &m);
        assert_eq!(
            err_code(&apply(&fx, ApplyOptions::default())),
            "INVALID_MANIFEST",
            "{field}"
        );
    }
    let fx = fixture("upperhash");
    let mut op = op_diff();
    op["sourceHash"] = serde_json::json!(sha(EN).to_uppercase());
    write_manifest(&fx.manifest, &manifest_json(vec![op]));
    assert_eq!(
        err_code(&apply(&fx, ApplyOptions::default())),
        "INVALID_MANIFEST"
    );
}

/// Logical equivalent of the symlink test that also runs on Windows: an intermediate
/// component that is a regular file, and a target that is a directory, are refused.
#[test]
fn non_directory_components_are_rejected() {
    let fx = fixture("notdir");
    fs::write(fx.game.join("blocker"), b"x").unwrap();
    let mut op = op_add();
    op["path"] = serde_json::json!("blocker/extra.txt");
    write_manifest(&fx.manifest, &manifest_json(vec![op]));
    assert_eq!(
        err_code(&apply(&fx, ApplyOptions::default())),
        "UNSAFE_PATH"
    );

    let fx = fixture("targetdir");
    let mut op = op_diff();
    op["path"] = serde_json::json!("data");
    write_manifest(&fx.manifest, &manifest_json(vec![op]));
    assert_eq!(
        err_code(&apply(&fx, ApplyOptions::default())),
        "UNSAFE_PATH"
    );
}

#[cfg(unix)]
#[test]
fn symlinks_escaping_the_game_dir_are_rejected() {
    use std::os::unix::fs::symlink;

    // directory symlink pointing outside: game/data → ../outside
    let fx = fixture("symdir");
    let outside = fx.base.join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("strings.json"), EN).unwrap();
    fs::rename(fx.game.join("data"), fx.base.join("data-real")).unwrap();
    symlink(&outside, fx.game.join("data")).unwrap();
    let before = snapshot(&fx.base);
    let r = apply(&fx, ApplyOptions::default());
    assert_eq!(err_code(&r), "UNSAFE_PATH", "{}", r.out);
    assert_eq!(snapshot(&fx.base), before);
    assert_eq!(fs::read(outside.join("strings.json")).unwrap(), EN);

    // target file is itself a symlink (even to a file inside the root)
    let fx = fixture("symfile");
    fs::rename(
        fx.game.join("data/strings.json"),
        fx.game.join("data/real.json"),
    )
    .unwrap();
    symlink(
        fx.game.join("data/real.json"),
        fx.game.join("data/strings.json"),
    )
    .unwrap();
    assert_eq!(
        err_code(&apply(&fx, ApplyOptions::default())),
        "UNSAFE_PATH"
    );

    // symlinked payload escaping the package
    let fx = fixture("sympay");
    fs::remove_file(fx.pkg.join("payload/0001.pat")).unwrap();
    symlink(fx.game.join("game.exe"), fx.pkg.join("payload/0001.pat")).unwrap();
    assert_eq!(
        err_code(&apply(&fx, ApplyOptions::default())),
        "UNSAFE_PATH"
    );

    // state dir replaced by a symlink: refuse instead of writing backups elsewhere
    let fx = fixture("symstate");
    let elsewhere = fx.base.join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    symlink(&elsewhere, fx.game.join(".babelforge")).unwrap();
    let r = apply(&fx, ApplyOptions::default());
    assert_eq!(code(&r), 20, "{}", r.out);
    assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);
    assert_eq!(fs::read(fx.game.join("data/strings.json")).unwrap(), EN);

    // a symlink planted at the temp-file name is never written through
    let fx = fixture("symtmp");
    let victim = fx.base.join("victim.txt");
    fs::write(&victim, b"do not touch").unwrap();
    symlink(&victim, fx.game.join("data/strings.json.bf-tmp")).unwrap();
    assert_eq!(code(&apply(&fx, ApplyOptions::default())), 0);
    assert_eq!(fs::read(&victim).unwrap(), b"do not touch");
    assert_eq!(fs::read(fx.game.join("data/strings.json")).unwrap(), PT);

    // symlink inside the root that stays inside is fine
    let fx = fixture("syminside");
    fs::rename(fx.game.join("data"), fx.game.join("data-real")).unwrap();
    symlink(fx.game.join("data-real"), fx.game.join("data")).unwrap();
    assert_eq!(code(&apply(&fx, ApplyOptions::default())), 0);
}

// ------------------------------------------------------------------ VPatch parser

fn run(old: &[u8], patch: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut out = Vec::new();
    vpatch::apply(
        &mut Cursor::new(old),
        old.len() as u64,
        &mut Cursor::new(patch),
        &mut out,
    )?;
    Ok(out)
}

#[test]
fn vpatch_real_genpat_fixture() {
    assert_eq!(run(EN, PAT).unwrap(), PT);
    // MD5 mode, exactly one patch
    assert_eq!(&PAT[..4], b"VPAT");
    assert_eq!(
        u32::from_le_bytes(PAT[4..8].try_into().unwrap()),
        0x8000_0001
    );
}

#[test]
fn vpatch_every_truncation_errors_without_panic() {
    for n in 0..PAT.len() {
        assert!(run(EN, &PAT[..n]).is_err(), "prefix {n} accepted");
    }
}

#[test]
fn vpatch_wrong_source_is_caught() {
    // shorter source: copy blocks fall outside → error; otherwise hashes catch it upstream
    assert!(run(&EN[..100], PAT).is_err());
}

struct XorShift(u64);
impl XorShift {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}

/// Light deterministic fuzz: random mutations of the real patch and random headers never panic,
/// and the output size never exceeds what the patch body can justify.
#[test]
fn vpatch_fuzz_never_panics() {
    let mut rng = XorShift(0x9E37_79B9_7F4A_7C15);
    for _ in 0..20_000 {
        let mut p = PAT.to_vec();
        let flips = 1 + (rng.next() % 8) as usize;
        for _ in 0..flips {
            let i = (rng.next() as usize) % p.len();
            p[i] = rng.next() as u8;
        }
        if rng.next().is_multiple_of(4) {
            let cut = (rng.next() as usize) % p.len();
            p.truncate(cut);
        }
        if let Ok(out) = run(EN, &p) {
            // each block is ≥ 2 patch bytes and copies at most the whole source
            assert!(out.len() as u64 <= (p.len() as u64) * (EN.len() as u64 + 255));
        }
    }
    for _ in 0..20_000 {
        let len = (rng.next() % 96) as usize;
        let mut p: Vec<u8> = (0..len).map(|_| rng.next() as u8).collect();
        if p.len() >= 8 && rng.next().is_multiple_of(2) {
            p[..4].copy_from_slice(b"VPAT");
            p[4..8].copy_from_slice(&0x8000_0001u32.to_le_bytes());
        }
        let _ = run(EN, &p);
    }
}

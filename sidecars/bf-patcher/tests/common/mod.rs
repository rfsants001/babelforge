#![allow(dead_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

pub const PATCH_ID: &str = "01HZY3K8Q4N5P6R7S8T9V0W1X2";
pub const EN: &[u8] = include_bytes!("../fixtures/strings.en.json");
pub const PT: &[u8] = include_bytes!("../fixtures/strings.pt.json");
pub const PAT: &[u8] = include_bytes!("../fixtures/0001.pat");
pub const EXE: &[u8] = b"MZ fake game executable v1.0";
pub const EXTRA: &[u8] = b"conteudo novo adicionado pelo patch\n";

static N: AtomicUsize = AtomicUsize::new(0);

pub fn sha(b: &[u8]) -> String {
    bf_patcher::hash::sha256_bytes(b)
}

/// Fresh directory under cargo's per-target tmp dir (no tempfile dependency).
pub fn tmpdir(tag: &str) -> PathBuf {
    let p = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!(
        "bfp-{tag}-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = fs::remove_dir_all(&p);
    fs::create_dir_all(&p).unwrap();
    p
}

pub struct Fx {
    pub base: PathBuf,
    pub game: PathBuf,
    pub pkg: PathBuf,
    pub manifest: PathBuf,
}

pub fn op_diff() -> serde_json::Value {
    serde_json::json!({"op":"diff","path":"data/strings.json","sourceHash":sha(EN),"targetHash":sha(PT),"payload":"payload/0001.pat"})
}

pub fn op_add() -> serde_json::Value {
    serde_json::json!({"op":"add","path":"data/pt-BR/extra.txt","targetHash":sha(EXTRA),"payload":"payload/0002.bin"})
}

pub fn manifest_json(ops: Vec<serde_json::Value>) -> serde_json::Value {
    serde_json::json!({
        "schemaVersion": 1,
        "patchId": PATCH_ID,
        "name": "Tradução PT-BR — Jogo de Teste",
        "version": "1.0.0",
        "game": {
            "title": "Jogo de Teste",
            "stores": [{"store":"steam","appId":"123"}],
            "compatibleBuilds": [{"anchorFile":"game.exe","anchorHash":sha(EXE)}],
            "locate": [{"kind":"steam-library","appId":"123"},{"kind":"manual"}]
        },
        "language": {"source":"en","target":"pt-BR"},
        "authors": ["tester"],
        "translationLicense": "CC-BY-4.0",
        "generator": {"name":"babelforge","version":"0.1.0","adapterId":"generic-json","adapterVersion":"0.1.0"},
        "operations": ops,
        "createdAt": "2026-12-06T12:00:00Z",
        "disclaimer": "Jogo e marcas pertencem aos respectivos donos."
    })
}

pub fn fixture(tag: &str) -> Fx {
    fixture_with(tag, vec![op_diff(), op_add()])
}

pub fn fixture_with(tag: &str, ops: Vec<serde_json::Value>) -> Fx {
    let base = tmpdir(tag);
    let game = base.join("game");
    let pkg = base.join("pkg");
    fs::create_dir_all(game.join("data")).unwrap();
    fs::create_dir_all(pkg.join("payload")).unwrap();
    fs::write(game.join("game.exe"), EXE).unwrap();
    fs::write(game.join("data/strings.json"), EN).unwrap();
    fs::write(pkg.join("payload/0001.pat"), PAT).unwrap();
    fs::write(pkg.join("payload/0002.bin"), EXTRA).unwrap();
    let manifest = pkg.join("manifest.json");
    write_manifest(&manifest, &manifest_json(ops));
    Fx {
        base,
        game,
        pkg,
        manifest,
    }
}

pub fn write_manifest(p: &Path, v: &serde_json::Value) {
    fs::write(p, serde_json::to_vec_pretty(v).unwrap()).unwrap();
}

/// Full recursive snapshot (paths → contents; directories → None). Does not follow symlinks.
pub fn snapshot(root: &Path) -> BTreeMap<String, Option<Vec<u8>>> {
    let mut m = BTreeMap::new();
    fn walk(root: &Path, dir: &Path, m: &mut BTreeMap<String, Option<Vec<u8>>>) {
        let mut entries: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        entries.sort();
        for p in entries {
            let rel = p
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let md = fs::symlink_metadata(&p).unwrap();
            if md.is_dir() {
                m.insert(rel, None);
                walk(root, &p, m);
            } else {
                m.insert(rel, Some(fs::read(&p).unwrap_or_default()));
            }
        }
    }
    walk(root, root, &mut m);
    m
}

pub struct Run {
    pub result: Result<(), bf_patcher::error::Error>,
    pub out: String,
}

pub fn apply(fx: &Fx, opts: bf_patcher::ops::ApplyOptions) -> Run {
    let mut buf = Vec::new();
    let result = {
        let mut ev = bf_patcher::events::Events::new(&mut buf);
        bf_patcher::ops::apply(&fx.manifest, &fx.game, &fx.pkg, &mut ev, opts)
    };
    finish(result, buf)
}

pub fn with_ev<F>(f: F) -> Run
where
    F: FnOnce(&mut bf_patcher::events::Events) -> Result<(), bf_patcher::error::Error>,
{
    let mut buf = Vec::new();
    let result = {
        let mut ev = bf_patcher::events::Events::new(&mut buf);
        f(&mut ev)
    };
    finish(result, buf)
}

pub fn code(r: &Run) -> u8 {
    r.result.as_ref().err().map_or(0, |e| e.exit_code())
}

pub fn err_code(r: &Run) -> &'static str {
    r.result.as_ref().err().map_or("OK", |e| e.code())
}

/// Mirrors main.rs: a failure is reported as a final `error` JSON line.
fn finish(result: Result<(), bf_patcher::error::Error>, mut buf: Vec<u8>) -> Run {
    if let Err(e) = &result {
        buf.extend_from_slice(format!("{}\n", e.to_json()).as_bytes());
    }
    Run {
        result,
        out: String::from_utf8(buf).unwrap(),
    }
}

pub fn keys(s: &BTreeMap<String, Option<Vec<u8>>>) -> Vec<(String, Option<String>)> {
    s.iter()
        .map(|(k, v)| (k.clone(), v.as_ref().map(|b| sha(b))))
        .collect()
}

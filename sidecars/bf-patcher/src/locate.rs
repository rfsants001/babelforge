//! `locate`: for now only validates a directory given with `--game` against the manifest
//! anchors (`compatibleBuilds[].anchorFile/anchorHash`).
//!
//! Stub (documented, not implemented yet): `registry` (HKLM/HKCU InstallLocation),
//! `steam-library` (libraryfolders.vdf + appmanifest_<id>.acf), `epic-manifest`
//! (ProgramData\Epic\EpicGamesLauncher\Data\Manifests\*.item), `gog-registry`. Each reports a
//! `STRATEGY_NOT_IMPLEMENTED` info event so the installer falls back to the manual folder page.

use crate::error::Error;
use crate::events::Events;
use crate::hash::sha256_file;
use crate::manifest::{LocateStrategy, Manifest};
use crate::pathguard::{display, Root};
use serde_json::json;
use std::path::Path;

/// Returns the index of the first compatible build whose anchor matches inside `dir`.
pub fn matching_build(m: &Manifest, root: &Root) -> Option<usize> {
    m.game.compatible_builds.iter().position(|b| {
        root.resolve_existing_file(&b.anchor_file)
            .ok()
            .and_then(|p| sha256_file(&p).ok())
            .is_some_and(|h| h == b.anchor_hash)
    })
}

pub fn locate(manifest: &Path, game: Option<&Path>, ev: &mut Events) -> Result<(), Error> {
    let m = Manifest::load(manifest)?;
    for s in &m.game.locate {
        let kind = match s {
            LocateStrategy::Manual => continue,
            LocateStrategy::Registry { .. } => "registry",
            LocateStrategy::SteamLibrary { .. } => "steam-library",
            LocateStrategy::EpicManifest { .. } => "epic-manifest",
            LocateStrategy::GogRegistry { .. } => "gog-registry",
        };
        ev.emit(json!({"event":"info","code":"STRATEGY_NOT_IMPLEMENTED","kind":kind}));
    }
    let mut candidates = Vec::new();
    if let Some(dir) = game {
        if let Ok(root) = Root::open(dir) {
            if let Some(i) = matching_build(&m, &root) {
                candidates.push(json!({"dir":display(root.path()),"via":"manual","build":i}));
            }
        }
    }
    ev.emit(json!({"event":"result","command":"locate","candidates":candidates}));
    Ok(())
}

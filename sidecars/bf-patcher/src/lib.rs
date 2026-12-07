//! bf-patcher core: writes into a third-party game folder, so every input (manifest, payload,
//! journal, receipt) is treated as untrusted. See docs SPEC §10–11 and SECURITY T1/T2.

pub mod error;
pub mod events;
#[cfg(any(test, feature = "fault-injection"))]
pub mod fault;
pub mod hash;
pub mod journal;
pub mod locate;
pub mod manifest;
pub mod ops;
pub mod pathguard;
pub mod vpatch;

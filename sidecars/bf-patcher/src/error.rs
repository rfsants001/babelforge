//! Error model and exit-code mapping (SPEC §11: 0 ok, 10 incompatible, 20 failed with the
//! game folder unchanged/restored, 30 rollback failed → manual restore from backup).

use serde::Serialize;
use std::io;

pub const EXIT_OK: u8 = 0;
pub const EXIT_INCOMPATIBLE: u8 = 10;
pub const EXIT_FAILED: u8 = 20;
pub const EXIT_ROLLBACK_FAILED: u8 = 30;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Mismatch {
    pub path: String,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual: Option<String>,
}

#[derive(Debug)]
pub enum Error {
    /// Nothing was touched (or everything was rolled back): exit 20.
    Failed { code: &'static str, message: String },
    /// The game folder does not match the patch: exit 10, nothing touched.
    Incompatible { mismatches: Vec<Mismatch> },
    /// Rollback/uninstall could not restore everything: exit 30.
    RollbackFailed {
        code: &'static str,
        message: String,
        backup_dir: String,
    },
    /// Test-only: simulated process crash (no rollback ran).
    #[cfg(any(test, feature = "fault-injection"))]
    Crashed,
}

impl Error {
    pub fn invalid(code: &'static str, message: impl Into<String>) -> Error {
        Error::Failed {
            code,
            message: message.into(),
        }
    }
    pub fn io(what: &str, e: io::Error) -> Error {
        Error::Failed {
            code: "IO_ERROR",
            message: format!("{what}: {e}"),
        }
    }
    pub fn exit_code(&self) -> u8 {
        match self {
            Error::Failed { .. } => EXIT_FAILED,
            #[cfg(any(test, feature = "fault-injection"))]
            Error::Crashed => EXIT_FAILED,
            Error::Incompatible { .. } => EXIT_INCOMPATIBLE,
            Error::RollbackFailed { .. } => EXIT_ROLLBACK_FAILED,
        }
    }
    pub fn code(&self) -> &'static str {
        match self {
            Error::Failed { code, .. } | Error::RollbackFailed { code, .. } => code,
            Error::Incompatible { .. } => "INCOMPATIBLE",
            #[cfg(any(test, feature = "fault-injection"))]
            Error::Crashed => "CRASHED",
        }
    }
    pub fn message(&self) -> String {
        match self {
            Error::Failed { message, .. } => message.clone(),
            Error::RollbackFailed {
                message,
                backup_dir,
                ..
            } => format!("{message}. Restore the original files manually from: {backup_dir}"),
            Error::Incompatible { mismatches } => {
                format!(
                    "game files do not match this patch ({} mismatch(es))",
                    mismatches.len()
                )
            }
            #[cfg(any(test, feature = "fault-injection"))]
            Error::Crashed => "simulated crash".into(),
        }
    }
    pub fn to_json(&self) -> serde_json::Value {
        let mut v = serde_json::json!({
            "event": "error",
            "code": self.code(),
            "message": self.message(),
            "exitCode": self.exit_code(),
        });
        match self {
            Error::Incompatible { mismatches } => v["mismatches"] = serde_json::json!(mismatches),
            Error::RollbackFailed { backup_dir, .. } => {
                v["backupDir"] = serde_json::json!(backup_dir)
            }
            _ => {}
        }
        v
    }
}

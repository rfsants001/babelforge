//! Fault injection for tests (SECURITY T2). Compiled ONLY with `--features fault-injection`
//! (or `cfg(test)`); off by default. There is deliberately no environment variable, CLI flag
//! or any other runtime switch: the release binary contains none of this code.

use crate::error::Error;

/// Named points in the apply / rollback / uninstall flows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Point {
    /// All originals backed up and journaled, nothing written yet.
    AfterBackup,
    /// Start of the N-th operation (0-based), i.e. after N completed operations.
    BeforeOp(usize),
    /// N-th operation: `.bf-tmp` written and verified, `rename` not yet done.
    BeforeRename(usize),
    /// N-th operation: renamed into place (its journal entry was written ahead of the rename).
    AfterRename(usize),
    /// Final verification pass over every target, before it runs.
    FinalVerify,
    /// Targets verified, receipt not yet written.
    BeforeReceipt,
    /// Receipt written, journal `committed` not yet appended.
    AfterReceipt,
    /// Rollback: before undoing the N-th journal write entry (reverse order, 0-based).
    RollbackUndo(usize),
    /// Uninstall: before restoring the N-th receipt file (reverse order, 0-based).
    UninstallRestore(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Returns an error: the normal error path runs (rollback in `apply`).
    Fail,
    /// Simulated process death: `apply` returns immediately without any rollback.
    Crash,
}

#[derive(Debug, Clone, Default)]
pub struct FaultPlan {
    faults: Vec<(Point, Mode)>,
}

impl FaultPlan {
    pub fn fail_at(mut self, p: Point) -> Self {
        self.faults.push((p, Mode::Fail));
        self
    }

    pub fn crash_at(mut self, p: Point) -> Self {
        self.faults.push((p, Mode::Crash));
        self
    }

    pub(crate) fn hit(&self, p: Point) -> Result<(), Error> {
        match self.faults.iter().find(|(q, _)| *q == p) {
            None => Ok(()),
            Some((_, Mode::Crash)) => Err(Error::Crashed),
            Some((_, Mode::Fail)) => Err(Error::invalid(
                "INJECTED_FAULT",
                format!("injected fault at {p:?}"),
            )),
        }
    }
}

//! JSON-lines event sink (stdout in the CLI, a buffer in tests).

use std::io::Write;

pub struct Events<'a> {
    out: &'a mut dyn Write,
}

impl<'a> Events<'a> {
    pub fn new(out: &'a mut dyn Write) -> Self {
        Events { out }
    }

    pub fn emit(&mut self, v: serde_json::Value) {
        // stdout closed by the parent is not a reason to abort a transaction midway.
        let _ = writeln!(self.out, "{v}");
        let _ = self.out.flush();
    }
}

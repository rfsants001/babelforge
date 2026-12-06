//! VPatch (`VPAT`) apply, streaming, `std` only (ADR-011).
//!
//! Format (written by NSIS GenPat 3.x, little endian):
//! ```text
//! "VPAT" | u32 nPatches (bit31 = MD5 mode, low 24 bits = count) |
//!   per patch: u32 nBlocks | src+dst checksums (2×4 CRC or 2×16 MD5) | u32 bodySize |
//!   body: nBlocks × block
//! block: 1|2|3 → copy  (len u8|u16|u32, u32 offset into the source)
//!        5|6|7 → literal (len u8|u16|u32, then len bytes)
//!        255   → target mtime (8 bytes, ignored)
//! ```
//! The patch is untrusted input. Every length/offset is checked against the source size and
//! against `MAX_FILE`; memory use is a fixed 64 KiB buffer regardless of what the patch says.
//! Internal CRC/MD5 are ignored on purpose: integrity is the manifest SHA-256
//! (`sourceHash` before, `targetHash` after).

use std::io::{self, Read, Seek, SeekFrom, Write};

const MAGIC: u32 = 0x5441_5056; // "VPAT"
/// Format limit (u32 offsets): source and output must stay below 4 GiB.
pub const MAX_FILE: u64 = u32::MAX as u64;
const BUF: usize = 64 * 1024;

fn bad(m: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("invalid VPatch: {m}"))
}

/// Reader that counts consumed bytes and maps EOF to `InvalidData` ("truncated").
struct Counted<'a, R: Read> {
    r: &'a mut R,
    n: u64,
}

impl<R: Read> Counted<'_, R> {
    fn exact(&mut self, buf: &mut [u8]) -> io::Result<()> {
        self.r.read_exact(buf).map_err(|e| {
            if e.kind() == io::ErrorKind::UnexpectedEof {
                bad("truncated")
            } else {
                e
            }
        })?;
        self.n += buf.len() as u64;
        Ok(())
    }
    fn u8(&mut self) -> io::Result<u8> {
        let mut b = [0; 1];
        self.exact(&mut b)?;
        Ok(b[0])
    }
    fn u16(&mut self) -> io::Result<u16> {
        let mut b = [0; 2];
        self.exact(&mut b)?;
        Ok(u16::from_le_bytes(b))
    }
    fn u32(&mut self) -> io::Result<u32> {
        let mut b = [0; 4];
        self.exact(&mut b)?;
        Ok(u32::from_le_bytes(b))
    }
}

/// Applies `patch` to `old` (of length `old_len`), streaming the result into `out`.
/// Returns the number of bytes written. Never panics on malformed input.
pub fn apply<S, P, W>(old: &mut S, old_len: u64, patch: &mut P, out: &mut W) -> io::Result<u64>
where
    S: Read + Seek,
    P: Read,
    W: Write,
{
    if old_len > MAX_FILE {
        return Err(bad("source file larger than 4 GiB"));
    }
    let mut p = Counted { r: patch, n: 0 };
    if p.u32()? != MAGIC {
        return Err(bad("bad magic"));
    }
    let n = p.u32()?;
    let md5 = n & 0x8000_0000 != 0;
    if n & 0x7F00_0000 != 0 || n & 0x00FF_FFFF != 1 {
        return Err(bad("expected exactly one patch per file"));
    }
    let blocks = p.u32()?;
    let mut ck = [0u8; 32];
    p.exact(&mut ck[..if md5 { 32 } else { 8 }])?;
    let body_size = p.u32()? as u64;
    let body_start = p.n;

    let mut buf = vec![0u8; BUF];
    let mut written = 0u64;
    for _ in 0..blocks {
        let t = p.u8()?;
        match t {
            1 | 2 | 3 | 5 | 6 | 7 => {
                let len = match t {
                    1 | 5 => p.u8()? as u64,
                    2 | 6 => p.u16()? as u64,
                    _ => p.u32()? as u64,
                };
                if len == 0 {
                    return Err(bad("empty block"));
                }
                if written + len > MAX_FILE {
                    return Err(bad("output larger than 4 GiB"));
                }
                if t <= 3 {
                    let off = p.u32()? as u64;
                    if off + len > old_len {
                        return Err(bad("copy block outside the source file"));
                    }
                    old.seek(SeekFrom::Start(off))?;
                    let mut left = len;
                    while left > 0 {
                        let k = left.min(BUF as u64) as usize;
                        old.read_exact(&mut buf[..k]).map_err(|e| {
                            if e.kind() == io::ErrorKind::UnexpectedEof {
                                bad("source file shorter than expected")
                            } else {
                                e
                            }
                        })?;
                        out.write_all(&buf[..k])?;
                        left -= k as u64;
                    }
                } else {
                    let mut left = len;
                    while left > 0 {
                        let k = left.min(BUF as u64) as usize;
                        p.exact(&mut buf[..k])?;
                        out.write_all(&buf[..k])?;
                        left -= k as u64;
                    }
                }
                written += len;
            }
            255 => {
                let mut ft = [0u8; 8];
                p.exact(&mut ft)?;
            }
            _ => return Err(bad("unknown block type")),
        }
        if p.n - body_start > body_size {
            return Err(bad("body larger than declared"));
        }
    }
    if p.n - body_start != body_size {
        return Err(bad("body size mismatch"));
    }
    // Exactly one patch: nothing may follow it.
    let mut extra = [0u8; 1];
    loop {
        match p.r.read(&mut extra) {
            Ok(0) => break,
            Ok(_) => return Err(bad("trailing data after patch")),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn header(blocks: u32, body: &[u8]) -> Vec<u8> {
        let mut v = Vec::new();
        v.extend_from_slice(b"VPAT");
        v.extend_from_slice(&0x8000_0001u32.to_le_bytes());
        v.extend_from_slice(&blocks.to_le_bytes());
        v.extend_from_slice(&[0u8; 32]);
        v.extend_from_slice(&(body.len() as u32).to_le_bytes());
        v.extend_from_slice(body);
        v
    }

    fn run(old: &[u8], patch: &[u8]) -> io::Result<Vec<u8>> {
        let mut out = Vec::new();
        apply(
            &mut Cursor::new(old),
            old.len() as u64,
            &mut Cursor::new(patch),
            &mut out,
        )?;
        Ok(out)
    }

    #[test]
    fn copy_and_literal() {
        // copy "hello" (off 0, len 5), literal " mundo", mtime block
        let mut body = vec![1, 5, 0, 0, 0, 0, 5, 6];
        body.extend_from_slice(b" mundo");
        body.push(255);
        body.extend_from_slice(&[0; 8]);
        assert_eq!(
            run(b"hello world", &header(3, &body)).unwrap(),
            b"hello mundo"
        );
    }

    #[test]
    fn rejects_malformed() {
        let ok_body = vec![1u8, 5, 0, 0, 0, 0];
        let cases: Vec<Vec<u8>> = vec![
            vec![],
            b"VPA".to_vec(),
            b"XPAT\x01\0\0\x80".to_vec(),
            // two patches
            {
                let mut v = header(1, &ok_body);
                v[4..8].copy_from_slice(&0x8000_0002u32.to_le_bytes());
                v
            },
            header(1, &[1, 5, 7, 0, 0, 0]), // copy outside source (7+5 > 11)
            header(1, &[3, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]), // huge copy
            header(1, &[5, 0]),             // empty literal
            header(1, &[7, 0xff, 0xff, 0xff, 0x7f]), // literal longer than patch (truncated)
            header(1, &[4, 1]),             // unknown block type
            header(2, &ok_body),            // declared 2 blocks, only 1
            {
                let mut v = header(1, &ok_body);
                v.push(0); // trailing garbage
                v
            },
            {
                let mut v = header(1, &ok_body);
                let l = v.len();
                v[l - 7] = 99; // body size mismatch (low byte of bodySize)
                v
            },
        ];
        for (i, c) in cases.iter().enumerate() {
            assert!(run(b"hello world", c).is_err(), "case {i} should fail");
        }
    }
}

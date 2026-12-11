import { existsSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readPatchPackage, type PatchMeta } from '@babelforge/patch-builder';
import { buildInstaller, nsisString, renderInstallerScript, renderTemplate, safeFolderName } from '../src/index.js';
import { META, makeVerifiedPatch, windowsPatcher, type Built } from './helpers.js';
import { fileURLToPath } from 'node:url';

let ok: Built;
let exe: { path: string; real: boolean };
const TEMPLATE = fileURLToPath(new URL('../templates/installer.nsi.hbs', import.meta.url));

beforeAll(async () => {
  ok = await makeVerifiedPatch();
  exe = await windowsPatcher(ok.root);
  console.info(`bf-patcher.exe: ${exe.real ? 'REAL (cargo xwin)' : 'stub'}`);
}, 900_000);
afterAll(() => ok.cleanup());

const out = (name = 'traducao-ptbr.exe') => join(ok.root, 'dist', name);

describe('nsisString', () => {
  it('escapes $, quotes and control characters', () => {
    expect(nsisString('a$b')).toBe('a$$b');
    expect(nsisString('say "hi"')).toBe('say $\\"hi$\\"');
    expect(nsisString('${X} $(Y) $0')).toBe('$${X} $$(Y) $$0');
    expect(nsisString('l1\r\nl2\tl3 l4')).toBe('l1 l2 l3 l4');
    expect(nsisString('Tradução')).toBe('Tradução');
  });
  it('safeFolderName keeps names valid on Windows', () => {
    expect(safeFolderName('Half: Life? <2>')).toBe('Half- Life- -2-');
    expect(safeFolderName('???')).toBe('-');
    expect(safeFolderName('...')).toBe('Game');
  });
  it('renderTemplate is single pass and rejects unknown placeholders', () => {
    expect(renderTemplate('{{A}}|{{B}}', { A: '{{B}}', B: 'x' })).toBe('{{B}}|x');
    expect(() => renderTemplate('{{NOPE}}', {})).toThrow(/placeholder/);
  });
});

describe('directive injection', () => {
  const marker = join('/tmp', `bf-pwned-${process.pid}`);
  const evil: PatchMeta = {
    ...META,
    name: `Evil" \n!system "touch ${marker}"\nSection "x`,
    authors: [`a"\n!execute "touch ${marker}"`, '$INSTDIR ${PATCH_ID} $(LangString) $\\"'],
    disclaimer: `d"\r\n!include "/etc/passwd"\n`,
    game: { ...META.game, title: `T"\n!system "touch ${marker}"` },
  };

  it('keeps every user value on its own quoted line (script text)', async () => {
    const b = await makeVerifiedPatch(evil);
    try {
      const pkg = await readPatchPackage(b.patchFile);
      const script = renderInstallerScript(
        pkg.manifest,
        {},
        { outFile: '/o/x.exe', patcherExe: '/p/bf-patcher.exe', manifestFile: '/m/manifest.json', pkgDir: '/m', licenseFile: '/l.txt' },
        await readFile(TEMPLATE, 'utf8'),
      );
      const clean = await readFile(TEMPLATE, 'utf8');
      const lines = script.split('\n');
      // No line may start with a directive that the template itself does not contain.
      for (const l of lines) {
        if (/^\s*!(system|execute|include|packhdr|finalize|delfile)\b/i.test(l)) {
          expect(clean.split('\n')).toContain(l);
        }
      }
      expect(lines.filter((l) => /^\s*Section\b/.test(l)).length).toBe(clean.split('\n').filter((l) => /^\s*Section\b/.test(l)).length);
      expect(script).not.toMatch(/^\s*!system/m);
      expect(script).toContain('Name "Evil$\\"  !system $\\"touch');
    } finally {
      await b.cleanup();
    }
  });

  it('compiles with makensis -WX and executes nothing', async () => {
    const b = await makeVerifiedPatch(evil);
    try {
      const r = await buildInstaller({ patchFile: b.patchFile, patcherExe: exe.path, outFile: join(b.root, 'evil.exe'), verification: b.verification });
      expect(r.sizeBytes).toBeGreaterThan(1000);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await b.cleanup();
    }
  });
});

describe('buildInstaller', () => {
  it('builds a real PE installer embedding bf-patcher.exe and the patch', async () => {
    const r = await buildInstaller({ patchFile: ok.patchFile, patcherExe: exe.path, outFile: out(), verification: ok.verification });
    const bytes = await readFile(r.outFile);
    expect(bytes.toString('latin1', 0, 2)).toBe('MZ');
    const peOffset = bytes.readUInt32LE(0x3c);
    expect(bytes.toString('latin1', peOffset, peOffset + 4)).toBe('PE\0\0');
    expect(bytes.readUInt16LE(peOffset + 4)).toBe(0x014c); // NSIS stub is i386
    // Larger than the stub (~50 KB) because the patcher and the patch are embedded.
    expect(r.sizeBytes).toBeGreaterThan(exe.real ? 250_000 : 40_000);
    expect((await stat(r.outFile)).size).toBe(r.sizeBytes);
    console.info(`installer size: ${r.sizeBytes} bytes (${exe.real ? 'real' : 'stub'} bf-patcher.exe)`);
  });

  it('refuses when the patch was not verified', async () => {
    await expect(
      buildInstaller({ patchFile: ok.patchFile, patcherExe: exe.path, outFile: out('no.exe'), verification: { ...ok.verification } }),
    ).rejects.toThrow(/not verified/);
    expect(existsSync(out('no.exe'))).toBe(false);
  });

  it('refuses when the patch changed after verification', async () => {
    const b = await makeVerifiedPatch();
    try {
      await writeFile(b.patchFile, 'tampered');
      await expect(
        buildInstaller({ patchFile: b.patchFile, patcherExe: exe.path, outFile: join(b.root, 'x.exe'), verification: b.verification }),
      ).rejects.toThrow(/changed after/);
    } finally {
      await b.cleanup();
    }
  });

  it('rejects a patcher that is not a PE file, and a missing makensis', async () => {
    const notPe = join(ok.root, 'not-pe.exe');
    await writeFile(notPe, 'hello');
    await expect(
      buildInstaller({ patchFile: ok.patchFile, patcherExe: notPe, outFile: out('a.exe'), verification: ok.verification }),
    ).rejects.toMatchObject({ code: 'INSTALLER_FAILED' });
    await expect(
      buildInstaller({ patchFile: ok.patchFile, patcherExe: exe.path, outFile: out('b.exe'), verification: ok.verification, makensis: '/nonexistent/makensis' }),
    ).rejects.toThrow(/makensis not found/);
  });

  it('reports makensis failures as INSTALLER_FAILED', async () => {
    await expect(
      buildInstaller({ patchFile: ok.patchFile, patcherExe: exe.path, outFile: out('c.exe'), verification: ok.verification, makensis: '/bin/false' }),
    ).rejects.toMatchObject({ code: 'INSTALLER_FAILED' });
  });
});

describe('template contract', () => {
  it('declares the required wizard behaviour', async () => {
    const t = await readFile(TEMPLATE, 'utf8');
    expect(t).toMatch(/bf-patcher\.exe" check [^\n]+ --update'/);
    expect(t).toMatch(/bf-patcher\.exe" apply [^\n]+ --update'/);
    for (const needle of [
      'Unicode true',
      'RequestExecutionLevel user',
      '!include "MUI2.nsh"',
      'MUI_PAGE_WELCOME',
      'MUI_PAGE_LICENSE',
      'MUI_PAGE_DIRECTORY',
      'MUI_PAGE_INSTFILES',
      'WriteUninstaller',
      'HKCU "${REG_KEY}"',
      'bf-patcher.exe" apply',
      'bf-patcher.exe" check',
      'bf-patcher.exe" uninstall',
      '${Case} 0',
      '${Case} 10',
      '${Case} 20',
      '${Case} 30',
      '/SD IDOK',
    ]) {
      expect(t, needle).toContain(needle);
    }
  });
});

describe('elevation (only when the game folder is not writable)', () => {
  it('stays RequestExecutionLevel user and elevates through a write probe', async () => {
    const t = await readFile(TEMPLATE, 'utf8');
    expect(t).toMatch(/^RequestExecutionLevel user$/m);
    expect(t).not.toMatch(/RequestExecutionLevel\s+(admin|highest)/);
    const fn = /Function EnsureWritable([\s\S]*?)\nFunctionEnd/.exec(t)?.[1] ?? '';
    // The probe comes first and returns before anything that elevates.
    const probe = fn.indexOf('FileOpen $R0 "$INSTDIR\\.bf-write-probe" w');
    const runas = fn.indexOf('ExecShell "runas" "$EXEPATH"');
    expect(probe).toBeGreaterThan(-1);
    expect(runas).toBeGreaterThan(probe);
    expect(fn.slice(probe, runas)).toContain('Return');
    // Same parameters, /D= last, and a guard against relaunch loops.
    expect(fn).toContain('StrCpy $R3 "/S "');
    expect(fn).toContain("'$R3/BFELEVATED /D=$INSTDIR'");
    expect(fn).toContain('${GetOptions} $R1 "/BFELEVATED"');
    expect(fn).toContain('${GetOptions} $R1 "/NOELEVATE"');
    // UAC denied / elevation impossible: own exit code, nothing touched.
    expect(t).toMatch(/Function NotWritableAbort\s+SetErrorLevel 40/);
    expect(fn).toMatch(/ExecShell[^\n]*\n\s*\$\{If\} \$\{Errors\}\s+Call NotWritableAbort/);
  });

  it('runs in silent mode (.onInit) and on the folder page, before check/apply', async () => {
    const t = await readFile(TEMPLATE, 'utf8');
    expect(t).toMatch(/Function \.onInit\s+\$\{If\} \$\{Silent\}\s+Call EnsureWritable/);
    const leave = /Function DirLeave([\s\S]*?)\nFunctionEnd/.exec(t)?.[1] ?? '';
    expect(leave.indexOf('Call EnsureWritable')).toBeGreaterThan(-1);
    expect(leave.indexOf('Call EnsureWritable')).toBeLessThan(leave.indexOf('bf-patcher.exe" check'));
  });

  it('compiles with makensis -WX', async () => {
    const o = out('elevation.exe');
    const r = await buildInstaller({ patchFile: ok.patchFile, patcherExe: exe.path, outFile: o, verification: ok.verification });
    expect(r.sizeBytes).toBeGreaterThan(10_000);
  }, 120_000);
});


import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { GameInstall, ProtectionReport } from '@babelforge/contracts';
import { failure, PipelineFailure } from './errors.js';

const antiCheat = /^(?:easyanticheat(?:_eos|_setup|_eos_setup)?|battleye|beservice(?:_x64)?|start_protected_game|gameguard|nprotect|xigncode3?|equ8|faceit_ac)(?:\.exe|\.dll|\.sys)?$/i;
const skip = /^(?:\.babelforge|node_modules|\.git|_CommonRedist)$/i;

export function checkProtection(report: ProtectionReport): void {
  if (report.anticheat.length) throw failure('PROTECTED_ANTICHEAT', 'Anti-cheat protection detected');
  if (report.encrypted.length) throw failure('PROTECTED_ENCRYPTED', 'Encrypted resource');
  if (report.signed.length) throw failure('PROTECTED_SIGNED', 'Signed resource');
  if (report.verdict === 'blocked') throw failure('PROTECTION_UNKNOWN', 'Unresolved protection');
}

/** Inspect names only. Never follow links or attempt to open protected payloads. */
export async function checkInstallation(game: GameInstall): Promise<void> {
  const root = resolve(game.installDir);
  const queue = new Set([root]);
  for (const path of game.executables) {
    const dir = resolve(root, dirname(path));
    const rel = relative(root, dir);
    if (isAbsolute(rel) || rel.startsWith('..')) throw failure('PROTECTION_UNKNOWN', 'Invalid executable location');
    // Only traverse from root so an intermediate link cannot leave the installation.
  }
  try {
    for (const dir of queue) {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (antiCheat.test(e.name)) throw failure('PROTECTED_ANTICHEAT', 'Anti-cheat protection detected');
        if (/\.(?:pak|utoc|assets|int|json|rpy|strings)\.(?:sig|signed)$/i.test(e.name)) throw failure('PROTECTED_SIGNED', 'Signed resource');
        if (/\.(?:pak|utoc|assets|int|json|rpy|strings)\.(?:encrypted|enc)$/i.test(e.name)) throw failure('PROTECTED_ENCRYPTED', 'Encrypted resource');
        if (e.isSymbolicLink() && /^(?:binaries|plugins|engine|content|data|localization)$/i.test(e.name)) {
          throw failure('PROTECTION_UNKNOWN', 'Cannot inspect a linked resource directory');
        }
        if (e.isDirectory() && !skip.test(e.name)) {
          if (queue.size >= 4096) throw failure('PROTECTION_UNKNOWN', 'Inspection limit reached');
          queue.add(join(dir, e.name));
        }
      }
    }
  } catch (e) {
    if (e instanceof PipelineFailure) throw e;
    throw failure('PROTECTION_UNKNOWN', 'Incomplete installation inspection');
  }
}

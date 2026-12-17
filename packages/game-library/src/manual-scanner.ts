import { createHash } from 'node:crypto';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  GameInstallSchema, legacyUnrealLayout,
  type BfError,
  type GameInstall,
  type Result,
  type StoreScanner,
} from '@babelforge/contracts';

/** Executables are searched in the install dir and up to this many subfolder levels below it. */
export const MAX_EXECUTABLE_DEPTH = 3;

export interface ManualScannerOptions {
  /** Clock used for `detectedAt`; injectable for tests. */
  now?: () => Date;
}

export interface ManualScanner extends StoreScanner {
  readonly store: 'manual';
  /** Registers the folder chosen by the user as a manual game. */
  add(dir: string): Promise<Result<GameInstall>>;
}

function notFound(message: string): Result<never> {
  const error: BfError = { code: 'GAME_NOT_FOUND', message };
  return { ok: false, error };
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

/** Lists *.exe files relative to `root`, without following symlinks or junctions. */
async function findExecutables(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.exe') {
        found.push(toPosix(path.relative(root, full)));
      } else if (entry.isDirectory() && depth < MAX_EXECUTABLE_DEPTH) {
        await walk(full, depth + 1);
      }
    }
  };
  await walk(root, 0);
  found.sort();
  // Patch identity must be tied to the campaign, never to a launcher or multiplayer.
  const layout = legacyUnrealLayout(found);
  return layout?.title ? [layout.executable, ...found.filter(path => path !== layout.executable)] : found;
}

export function createManualScanner(options: ManualScannerOptions = {}): ManualScanner {
  const now = options.now ?? (() => new Date());

  return {
    store: 'manual',
    isAvailable: async () => true,
    // Manual entries are persisted by the caller (storage); there is nothing to enumerate.
    scan: async () => [],

    async add(dir: string): Promise<Result<GameInstall>> {
      if (!path.isAbsolute(dir)) return notFound(`caminho não absoluto: ${dir}`);

      let installDir: string;
      try {
        installDir = await realpath(dir);
        const info = await stat(installDir);
        if (!info.isDirectory()) return notFound(`não é uma pasta: ${dir}`);
      } catch {
        return notFound(`pasta não encontrada: ${dir}`);
      }

      const game = {
        id: `manual:${createHash('sha256').update(installDir).digest('hex')}`,
        store: 'manual' as const,
        title: path.basename(installDir) || installDir,
        installDir,
        executables: await findExecutables(installDir),
        detectedAt: now().toISOString(),
      };
      return { ok: true, value: GameInstallSchema.parse(game) };
    },
  };
}

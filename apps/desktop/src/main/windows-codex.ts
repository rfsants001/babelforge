import { readdirSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** The Windows Codex app keeps its CLI in a versioned folder outside the user PATH. */
export function findWindowsCodex(env: NodeJS.ProcessEnv): string | undefined {
  const installedOnPath = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).some((dir) => {
    if (!dir) return false;
    try {
      return statSync(join(dir, 'codex.exe'), { throwIfNoEntry: false })?.isFile() ?? false;
    } catch {
      return false;
    }
  });
  if (installedOnPath) return undefined;

  const localAppData = env['LOCALAPPDATA'];
  if (!localAppData) return undefined;
  const root = join(localAppData, 'OpenAI', 'Codex', 'bin');
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((dir) => dir.isDirectory())
      .flatMap((dir) => {
        const bin = join(root, dir.name, 'codex.exe');
        const stat = statSync(bin, { throwIfNoEntry: false });
        return stat?.isFile() ? [{ bin, modified: stat.mtimeMs }] : [];
      })
      .sort((a, b) => b.modified - a.modified)[0]?.bin;
  } catch {
    return undefined;
  }
}

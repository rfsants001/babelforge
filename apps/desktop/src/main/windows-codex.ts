import { readdirSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

function executable(path: string): boolean {
  if (!isAbsolute(path)) return false;
  try { return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false; }
  catch { return false; }
}

function onPath(env: NodeJS.ProcessEnv, name: string): boolean {
  return (env['PATH'] ?? env['Path'] ?? '').split(delimiter).some(dir => executable(join(dir, name)));
}

/** The native Claude Code installer may not have updated the desktop's PATH yet. */
export function findWindowsClaude(env: NodeJS.ProcessEnv): string | undefined {
  if (onPath(env, 'claude.exe') || !env['USERPROFILE']) return;
  const bin = join(env['USERPROFILE'], '.local', 'bin', 'claude.exe');
  return executable(bin) ? bin : undefined;
}

/** The Windows Codex app may keep its CLI in a versioned folder outside PATH. */
export function findWindowsCodex(env: NodeJS.ProcessEnv): string | undefined {
  if (onPath(env, 'codex.exe')) return;
  const localAppData = env['LOCALAPPDATA'];
  if (!localAppData || !isAbsolute(localAppData)) return undefined;
  const root = join(localAppData, 'OpenAI', 'Codex', 'bin');
  const direct = join(root, 'codex.exe');
  if (executable(direct)) return direct;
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

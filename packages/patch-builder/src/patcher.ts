import { execFile } from 'node:child_process';
import { PatchBuilderError } from './errors.js';

export interface PatcherRun {
  code: number;
  stdout: string;
  stderr: string;
}

export function runPatcher(bin: string, args: string[], timeout = 0): Promise<PatcherRun> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr });
      const e = err as NodeJS.ErrnoException & { code?: number | string };
      if (typeof e.code === 'number') return resolve({ code: e.code, stdout, stderr });
      reject(new PatchBuilderError('SIDECAR_FAILED', `cannot run bf-patcher (${bin}): ${err.message}`));
    });
  });
}

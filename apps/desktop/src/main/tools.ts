import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { PipelineTools } from '@babelforge/core';

/**
 * Ferramentas empacotadas em `resources/` (electron-builder `extraResources`, ver electron-builder.yml):
 *   resources/bin/bf-patcher.exe, resources/bin/GenPat.exe, resources/bin/nsis/makensis.exe
 * Em dev (app não empacotado) devolve `{}` e o `resolveTools` do runtime decide (env > sidecars/ > PATH).
 */
export function packagedTools(
  resourcesPath: string | undefined,
  isPackaged: boolean,
  exists: (p: string) => boolean = existsSync,
): Partial<PipelineTools> {
  if (!isPackaged || !resourcesPath) return {};
  const bin = join(resourcesPath, 'bin');
  const pick = (p: string): string | undefined => (exists(p) ? p : undefined);
  const patcherExe = pick(join(bin, 'bf-patcher.exe'));
  const unityBin = pick(join(bin, 'bf-unity', 'bf-unity.exe'));
  const genPat = pick(join(bin, 'GenPat.exe'));
  const makensis = pick(join(bin, 'nsis', 'makensis.exe'));
  return {
    ...(patcherExe ? { patcherExe, patcherBin: patcherExe } : {}),
    ...(unityBin ? { unityBin } : {}),
    ...(genPat ? { genPat } : {}),
    ...(makensis ? { makensis } : {}),
  };
}

/** Mock só em dev/teste: o app empacotado ignora a flag. */
export function shouldUseMockCore(env: NodeJS.ProcessEnv, isPackaged: boolean): boolean {
  return !isPackaged && env['BF_MOCK_CORE'] === '1';
}

/** Provider mock no lugar do `ollama` da UI: só em dev/teste com BF_MOCK_PROVIDER=1 (smoke E2E). */
export function shouldMockProvider(env: NodeJS.ProcessEnv, isPackaged: boolean): boolean {
  return !isPackaged && env['BF_MOCK_PROVIDER'] === '1';
}

/** Só dev/teste (E2E): ids que a revisão do provider mock marca como "fix" (BF_MOCK_REVIEW_FIX=id1,id2). */
export function mockReviewFixIds(env: NodeJS.ProcessEnv, isPackaged: boolean): string[] {
  if (!shouldMockProvider(env, isPackaged)) return [];
  return (env['BF_MOCK_REVIEW_FIX'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

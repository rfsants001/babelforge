import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { checkedWorkDir, installedPatchBaseline, listFiles, sourceHash } from '@babelforge/adapter-kit';
import type { Adapter, AdapterContext, AdapterManifest, ExtractedSegment, Segment, ValidationIssue } from '@babelforge/contracts';
import { z } from 'zod';

const safePath = z.string().refine((path) => path.split('/').every((part) =>
  part !== '' && part !== '.' && part !== '..' && !/[\\:<>|?*"\p{Cc}]/u.test(part),
));

const Entry = z.object({ file: safePath, asset: z.string().min(1), key: z.string().min(1), source: z.string() });
const Response = z.object({
  entries: z.array(Entry), files: z.array(safePath), detectedFormats: z.array(z.literal('unity-i2')).default([]),
});
type Entry = z.infer<typeof Entry>;
type Change = Entry & { target: string };
type SourceRequest = { root: string; originals?: Record<string, string | null> };
type Request = SourceRequest & ({ method: 'extract' } | { method: 'apply'; output: string; changes: Change[] });

const manifest: AdapterManifest = {
  id: 'unity-localization', name: 'Unity Localization', version: '0.1.0', engines: ['unity-mono', 'unity-il2cpp'],
  stability: 'experimental', level: 'L2', formats: ['unity-textasset-csv', 'managed-localization-catalog'],
  targetEncoding: 'utf-8',
  patchStrategies: ['binary-diff'], sidecar: { id: 'bf-unity', minVersion: '0.1.0' }, license: 'MIT',
};

function call(bin: string, args: readonly string[], req: Request, signal: AbortSignal): Promise<z.infer<typeof Response>> {
  return new Promise((resolveCall, reject) => {
    const child = execFile(bin, args, { encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, signal }, (error, stdout, stderr) => {
      if (error) {
        const message = stderr.trim().slice(0, 300) || 'Could not run the bf-unity sidecar.';
        const code = signal.aborted ? 'CANCELLED' : 'SIDECAR_FAILED';
        reject(Object.assign(new Error(message), { code }));
        return;
      }
      try {
        resolveCall(Response.parse(JSON.parse(stdout)));
      } catch {
        reject(Object.assign(new Error('Invalid bf-unity response'), { code: 'SIDECAR_FAILED' }));
      }
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(JSON.stringify(req));
  });
}

const toId = (entry: Entry) => 'unity:' + entry.file + '#' + entry.asset + '/' + encodeURIComponent(entry.key);
const applicable = (s: Segment) => s.status === 'translated' || s.status === 'reviewed';

function entryCategory(key: string): 'menu' | 'dialogue' | 'description' | undefined {
  if (/(?:^|[./_])(?:menu|interface|ui)(?:[./_]|$)/i.test(key)) return 'menu';
  if (/(?:^|[./_])(?:dialogue|dialog)(?:[./_]|$)/i.test(key)) return 'dialogue';
  if (/(?:^|[./_])(?:description|desc)(?:[./_]|$)/i.test(key)) return 'description';
  return undefined;
}

async function originalUnityFiles(ctx: AdapterContext): Promise<SourceRequest> {
  const root = ctx.game.installDir;
  const baseline = ctx.project.id ? await installedPatchBaseline(root, ctx.project.id) : undefined;
  if (!baseline) return { root };
  const originals: Record<string, string | null> = {};
  for (const path of baseline.paths) {
    ctx.signal.throwIfAborted();
    if (/\.(?:assets|dll)$/i.test(path)) originals[path] = await baseline(path);
  }
  return { root, originals };
}

export function createUnityAdapter(bin: string, args: readonly string[] = []): Adapter {
  const extract = (input: SourceRequest, ctx: AdapterContext) => call(bin, args, { method: 'extract', ...input }, ctx.signal);
  return {
    manifest,
    async detect({ game }) {
      const files = await readdir(game.installDir, { withFileTypes: true });
      const data = files.some((file) => file.isDirectory() && /_Data$/i.test(file.name));
      const player = files.some((file) => file.isFile() && /^(UnityPlayer|GameAssembly)\.dll$/i.test(file.name));
      return data && player ? 1 : data ? 0.6 : 0;
    },
    async inspect(ctx) {
      const root = ctx.game.installDir;
      const files = await readdir(root);
      const engine = files.some((file) => file.toLowerCase() === 'gameassembly.dll') ? 'unity-il2cpp' : 'unity-mono';
      const supportedLanguage = ctx.project.languages.source.toLowerCase().split('-')[0] === 'en';
      const { entries, detectedFormats } = supportedLanguage ? await extract(await originalUnityFiles(ctx), ctx) : { entries: [], detectedFormats: [] };
      const foundI2 = detectedFormats.length > 0;
      return {
        gameId: ctx.game.id, adapterId: manifest.id, engine: { engine, confidence: 1, evidences: [] },
        level: manifest.level, strategy: 'binary-diff',
        protection: { verdict: 'warn', encrypted: [], anticheat: [], signed: [] },
        estimatedSegments: entries.length, estimatedChars: entries.reduce((sum, entry) => sum + entry.source.length, 0),
        formatCoverage: [
          { format: 'unity-catalog', segments: entries.filter((entry) => entry.file.toLowerCase().endsWith('.dll')).length },
          { format: 'unity-textasset', segments: entries.filter((entry) => !entry.file.toLowerCase().endsWith('.dll')).length },
          ...(foundI2 ? [{ format: 'unity-i2' as const, segments: 0, status: 'unsupported' as const }] : []),
        ],
        textCoverage: [
          { kind: 'game-text', status: entries.length ? 'included' : 'missing', segments: entries.length },
          { kind: 'scripts', status: 'unsupported' },
          { kind: 'audio', status: 'unsupported' },
          { kind: 'images', status: 'unsupported' },
        ],
        blockers: entries.length ? [] : [{ code: 'ADAPTER_UNAVAILABLE', message: supportedLanguage ? 'No supported Unity localization table found' : 'Unity currently requires an English source language' }],
        warnings: ['Replaces the English text in supported localization tables. Text baked into images, other scripts and voice audio are outside this adapter.'],
      };
    },
    async extract(ctx): Promise<ExtractedSegment[]> {
      const { entries } = await extract(await originalUnityFiles(ctx), ctx);
      return entries.map((entry) => ({
        id: toId(entry), source: entry.source, context: { file: entry.file, key: entry.key, ...(entryCategory(entry.key) ? { category: entryCategory(entry.key)! } : {}) }, tokenProfile: 'unity-rich-text',
      }));
    },
    async apply(ctx, segments) {
      const input = await originalUnityFiles(ctx);
      const { entries } = await extract(input, ctx);
      const byId = new Map(entries.map((entry) => [toId(entry), entry]));
      const changes = segments.filter(applicable).map((segment) => {
        const entry = byId.get(segment.id);
        if (!entry || sourceHash(entry.source) !== segment.sourceHash) {
          throw Object.assign(new Error('A Unity source string changed: ' + segment.id), { code: 'SOURCE_HASH_MISMATCH' });
        }
        return { ...entry, target: segment.target };
      });
      const output = join(await checkedWorkDir(input.root, ctx.workDir), 'applied');
      await rm(output, { recursive: true, force: true });
      await mkdir(output, { recursive: true });
      const { files } = await call(bin, args, { method: 'apply', ...input, output, changes }, ctx.signal);
      return { appliedFiles: files, appliedSegments: changes.length, skippedSegments: segments.length - changes.length };
    },
    async build(ctx) {
      const work = await checkedWorkDir(ctx.game.installDir, ctx.workDir);
      const from = join(work, 'applied');
      const to = join(work, 'build');
      await rm(to, { recursive: true, force: true });
      const outputs = await listFiles(from);
      for (const file of outputs) {
        ctx.signal.throwIfAborted();
        const path = join(to, file);
        await mkdir(dirname(path), { recursive: true });
        await copyFile(join(from, file), path);
      }
      return { outputs, strategy: 'binary-diff' };
    },
    async verify(ctx, segments) {
      const todo = segments.filter(applicable);
      if (!todo.length) return { ok: true, checkedSegments: 0, issues: [] };
      const { entries } = await extract({ root: join(ctx.workDir, 'build') }, ctx);
      const values = new Map(entries.map((entry) => [toId(entry), entry.source]));
      const issues: ValidationIssue[] = todo.filter((s) => values.get(s.id) !== s.target).map((s) => ({
        rule: 'encoding', severity: 'error', segmentId: s.id, message: 'Unity build text differs from target',
      }));
      return { ok: !issues.length, issues, checkedSegments: todo.length };
    },
  };
}

import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { checkedWorkDir, listFiles, sourceHash } from '@babelforge/adapter-kit';
import { type Adapter, type AdapterContext, type AdapterManifest, type Segment } from '@babelforge/contracts';
import { identify, readCatalog } from './catalog.js';
import { menuFonts } from './fonts.js';
import { prepareExportTarget } from './strings.js';

export const manifest: AdapterManifest = {
  id: 'unreal-legacy', name: 'Unreal Engine 2 / 3', version: '0.1.0',
  engines: ['unreal-2', 'unreal-3'], formats: ['unreal-int', 'unreal-lbf', 'unreal-ibf', 'unreal-srt', 'unreal-bsm', 'unreal-u', 'unreal-swf'],
  stability: 'experimental', level: 'L2', patchStrategies: ['binary-diff'], license: 'MIT',
};

const applicable = (s: Segment) => s.status === 'translated' || s.status === 'reviewed';
function mismatch(id: string): never {
  throw Object.assign(new Error('Unreal original changed: ' + id), { code: 'SOURCE_HASH_MISMATCH' });
}

async function render(ctx: AdapterContext, targets: Segment[]) {
  const pending = new Map(targets.map(s => [s.id, s]));
  if (pending.size !== targets.length) throw new Error('Duplicate Unreal translation.');
  const files = new Map<string, Buffer>();
  if (!pending.size) return files;
  const { resources, movies } = await readCatalog(ctx);
  const labels = new Map<string, Set<string>>();
  for (const resource of resources) {
    const values = new Map<string, string>();
    for (const entry of resource.segments) {
      const target = pending.get(entry.id);
      if (!target) continue;
      if (sourceHash(entry.source) !== target.sourceHash || entry.source !== target.source) mismatch(entry.id);
      const text = prepareExportTarget({ ...target, context: entry.context });
      values.set(entry.id, text);
      const menu = movies.length && /^gui\.int\/([\w.-]+)\//i.exec(entry.context.key ?? '');
      if (menu && text !== entry.source) {
        const section = menu[1]!.toLowerCase();
        for (const ch of text + text.toUpperCase()) {
          if (!/[À-ÿ]/u.test(ch)) continue;
          if (!labels.has(section)) labels.set(section, new Set());
          labels.get(section)!.add(ch);
        }
      }
      pending.delete(entry.id);
    }
    if (values.size) files.set(resource.file, resource.render(values));
  }
  if (pending.size) mismatch(pending.keys().next().value!);
  for (const [file, data] of await menuFonts(movies, labels, ctx.signal)) files.set(file, data);
  return files;
}

export const legacyUnrealAdapter: Adapter = {
  manifest, prepareExportTarget,
  translationDefaults: {
    cliBatchSize: 80,
    styleGuide: 'Translate every visible string into the requested language. Use natural, concise menu labels and consistent terminology across the game and expansions. Preserve proper names, markup, placeholders, escapes and internal quotes. Use straight quotes and Western punctuation. Never add line breaks, comments or prefixes.',
  },
  async detect({ game }) {
    const layout = await identify(game);
    return layout ? (layout.title ? 1 : 0.8) : 0;
  },
  async inspect(ctx) {
    const { layout, segments, formatCoverage, warnings } = await readCatalog(ctx);
    const menus = segments.filter(s => s.context.category === 'menu').length;
    const text = segments.length - menus;
    return {
      gameId: ctx.game.id, adapterId: manifest.id, engine: { engine: layout.engine, confidence: layout.title ? 1 : 0.8, evidences: [] },
      protection: { verdict: 'warn', encrypted: [], anticheat: [], signed: [] },
      level: manifest.level, strategy: 'binary-diff', estimatedSegments: segments.length,
      estimatedChars: segments.reduce((n, s) => n + s.source.length, 0), formatCoverage,
      textCoverage: [
        { kind: 'game-text', status: text ? 'included' : 'missing', segments: text },
        { kind: 'menu', status: menus ? 'included' : 'missing', segments: menus },
        { kind: 'scripts', status: 'unsupported' }, { kind: 'audio', status: 'unsupported' }, { kind: 'images', status: 'unsupported' },
      ],
      blockers: segments.length ? [] : [{ code: 'ADAPTER_UNAVAILABLE', message: 'No supported text found for the source language.' }],
      warnings: [...warnings, 'Keep the source language selected. Only extracted text is counted. Check menus, maps and installed DLC in game.'],
    };
  },
  async extract(ctx) {
    return (await readCatalog(ctx)).segments;
  },
  async apply(ctx, segments) {
    const output = join(await checkedWorkDir(ctx.game.installDir, ctx.workDir), 'applied');
    const targets = segments.filter(applicable);
    const files = await render(ctx, targets);
    await rm(output, { recursive: true, force: true });
    for (const [file, bytes] of files) {
      ctx.signal.throwIfAborted();
      const path = join(output, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes, { flag: 'wx' });
    }
    return { appliedFiles: [...files.keys()], appliedSegments: targets.length, skippedSegments: segments.length - targets.length };
  },
  async build(ctx) {
    const work = await checkedWorkDir(ctx.game.installDir, ctx.workDir);
    const input = join(work, 'applied');
    const output = join(work, 'build');
    const outputs = await listFiles(input);
    await rm(output, { recursive: true, force: true });
    for (const file of outputs) {
      ctx.signal.throwIfAborted();
      const target = join(output, file);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(input, file), target);
    }
    return { outputs, strategy: 'binary-diff' };
  },
  async verify(ctx, segments) {
    const root = join(await checkedWorkDir(ctx.game.installDir, ctx.workDir), 'build');
    const targets = segments.filter(applicable);
    const expected = await render(ctx, targets);
    const actual = await listFiles(root);
    const wrong = new Set<string>();
    for (const file of actual) {
      if (!expected.get(file)?.equals(await readFile(join(root, file)))) wrong.add(file);
      expected.delete(file);
    }
    for (const file of expected.keys()) wrong.add(file);
    const issues = [...wrong].map(file => ({
      rule: 'encoding' as const, severity: 'error' as const, segmentId: targets.find(s => s.context.file === file)?.id ?? file, message: 'Unreal file differs from expected build: ' + file,
    }));
    if (!issues.length) {
      const readback = await readCatalog(ctx, root);
      const values = new Map(readback.segments.map(s => [s.id, s.source]));
      // An unchanged map value stays in its original BSM, outside the patch.
      for (const s of targets) {
        if (s.source !== s.target && values.get(s.id) !== s.target) {
          issues.push({ rule: 'encoding', severity: 'error', segmentId: s.id, message: 'Unreal target not recovered: ' + s.id });
        }
      }
    }
    return { ok: !issues.length, checkedSegments: targets.length, issues };
  },
};

export default legacyUnrealAdapter;

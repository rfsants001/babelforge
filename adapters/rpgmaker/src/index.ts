import { copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { checkedWorkDir, extractProtectedTokens, installedPatchBaseline, listFiles, sourceHash } from '@babelforge/adapter-kit';
import type { Adapter, AdapterContext, AdapterManifest, Segment, ValidationIssue } from '@babelforge/contracts';
import { gameFile, Json, slotsOf, type Slot } from './slots.js';

export const manifest: AdapterManifest = {
  id: 'rpgmaker-json', name: 'RPG Maker MV / MZ', version: '0.1.0', engines: ['rpgmaker-mv', 'rpgmaker-mz'],
  stability: 'experimental', level: 'L2', formats: ['rpgmaker-database-json', 'rpgmaker-events-json'],
  targetEncoding: 'utf-8', patchStrategies: ['binary-diff'], license: 'MIT',
};

const stat = (path: string) => lstat(path).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
  return undefined;
});

async function gameLayout(root: string) {
  for (const [prefix, marker, engine] of [
    ['', 'rmmz_core.js', 'rpgmaker-mz'], ['www/', 'rpg_core.js', 'rpgmaker-mv'], ['', 'rpg_core.js', 'rpgmaker-mv'],
  ] as const) {
    if (!(await stat(join(root, prefix)))?.isDirectory()) continue;
    if (!(await stat(join(root, prefix, 'js')))?.isDirectory() || !(await stat(join(root, prefix, 'data')))?.isDirectory()) continue;
    if ((await stat(join(root, prefix, 'js', marker)))?.isFile() && (await stat(join(root, prefix, 'data', 'System.json')))?.isFile()) {
      return { directory: prefix + 'data', engine };
    }
  }
  return undefined;
}

async function texts(ctx: AdapterContext, builtRoot?: string) {
  const game = ctx.game.installDir;
  const layout = await gameLayout(game);
  if (!layout) return { documents: [], engine: 'rpgmaker-mz' as const };
  const root = builtRoot ?? game;
  const folder = join(root, layout.directory);
  const original = !builtRoot && ctx.project.id ? await installedPatchBaseline(game, ctx.project.id) : undefined;
  const documents: { file: string; data: Json; slots: Slot[] }[] = [];
  if (!(await stat(folder))?.isDirectory()) return { documents, engine: layout.engine };
  const files = await readdir(folder, { withFileTypes: true });
  for (const entry of files.sort((a, b) => a.name.localeCompare(b.name))) {
    ctx.signal.throwIfAborted();
    if (!entry.isFile() || !gameFile.test(entry.name)) continue;
    const file = layout.directory + '/' + entry.name;
    const path = original ? await original(file) : join(root, file);
    if (!path) continue;
    if ((await lstat(path)).size > 32 * 1024 * 1024) throw new Error('RPG Maker text database exceeds supported size.');
    const content = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path));
    const data = Json.parse(JSON.parse(content));
    documents.push({ file, data, slots: slotsOf(file, basename(file, '.json'), data) });
  }
  return { documents, engine: layout.engine };
}

const applicable = (segment: Segment) => segment.status === 'translated' || segment.status === 'reviewed';
const mismatch = (id: string) => Object.assign(new Error('RPG Maker source changed: ' + id), { code: 'SOURCE_HASH_MISMATCH' });

export const rpgMakerAdapter: Adapter = {
  manifest,
  prepareExportTarget(segment) {
    const tokens = (text: string) => JSON.stringify(extractProtectedTokens(text, 'rpgmaker'));
    if (tokens(segment.source) !== tokens(segment.target)) throw new Error('RPG Maker control codes changed.');
    return segment.target;
  },
  async detect({ game }) { return (await gameLayout(game.installDir)) ? 1 : 0; },
  async inspect(ctx) {
    const { documents, engine } = await texts(ctx);
    const segments = documents.flatMap((doc) => doc.slots.map(({ segment }) => segment));
    const menu = segments.filter((segment) => segment.context.category === 'menu').length;
    return {
      gameId: ctx.game.id, adapterId: manifest.id, engine: { engine, confidence: 1, evidences: [] },
      protection: { verdict: 'warn', encrypted: [], anticheat: [], signed: [] },
      level: manifest.level, strategy: 'binary-diff', estimatedSegments: segments.length,
      estimatedChars: segments.reduce((sum, segment) => sum + segment.source.length, 0),
      textCoverage: [
        { kind: 'game-text', status: segments.length > menu ? 'included' : 'missing', segments: segments.length - menu },
        { kind: 'menu', status: menu ? 'included' : 'missing', segments: menu },
        { kind: 'scripts', status: 'unsupported' }, { kind: 'images', status: 'unsupported' }, { kind: 'audio', status: 'unsupported' },
      ],
      blockers: segments.length ? [] : [{ code: 'ADAPTER_UNAVAILABLE', message: 'No supported RPG Maker text data found.' }],
      warnings: ['Uses readable RPG Maker JSON files. Custom plugin text, artwork and voice files remain outside this adapter.'],
    };
  },
  async extract(ctx) { return (await texts(ctx)).documents.flatMap((doc) => doc.slots.map(({ segment }) => segment)); },
  async apply(ctx, segments) {
    const requested = new Map(segments.filter(applicable).map((segment) => [segment.id, segment]));
    const count = requested.size;
    const { documents } = await texts(ctx);
    const files = documents.filter(({ slots }) => {
      let changed = false;
      for (const slot of slots) {
        const segment = requested.get(slot.segment.id);
        if (!segment) continue;
        if (segment.sourceHash !== sourceHash(slot.segment.source)) throw mismatch(segment.id);
        slot.replace(rpgMakerAdapter.prepareExportTarget!(segment));
        requested.delete(segment.id);
        changed = true;
      }
      return changed;
    });
    if (requested.size) throw mismatch(requested.keys().next().value!);
    const output = join(await checkedWorkDir(ctx.game.installDir, ctx.workDir), 'applied');
    await rm(output, { recursive: true, force: true });
    for (const { file, data } of files) {
      const target = join(output, file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, JSON.stringify(data) + '\n', { flag: 'wx', encoding: 'utf8' });
    }
    return { appliedFiles: files.map(({ file }) => file), appliedSegments: count, skippedSegments: segments.length - count };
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
    const { documents } = await texts(ctx, join(ctx.workDir, 'build'));
    const output = new Map(documents.flatMap((doc) => doc.slots.map(({ segment }) => [segment.id, segment.source] as const)));
    const todo = segments.filter(applicable);
    const issues: ValidationIssue[] = todo.filter((segment) => output.get(segment.id) !== segment.target).map((segment) => ({
      segmentId: segment.id, rule: 'encoding', severity: 'error', message: 'RPG Maker build text differs from target.',
    }));
    return { ok: !issues.length, checkedSegments: todo.length, issues };
  },
};
export default rpgMakerAdapter;

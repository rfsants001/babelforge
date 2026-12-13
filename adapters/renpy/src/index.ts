import { copyFile, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { checkedWorkDir, extractProtectedTokens, installedPatchBaseline, listFiles, sourceHash } from '@babelforge/adapter-kit';
import { SafeRelativePathSchema, type Adapter, type AdapterContext, type AdapterManifest, type Segment } from '@babelforge/contracts';
import { encodeLiteral, readSlots } from './script.js';

export const manifest: AdapterManifest = {
  id: 'renpy-generated', name: 'Ren’Py', version: '0.1.0',
  engines: ['renpy'], formats: ['renpy-generated-rpy'], stability: 'experimental', level: 'L2',
  targetEncoding: 'utf-8', patchStrategies: ['binary-diff'], license: 'MIT',
};

const aliases: Record<string, readonly string[]> = {
  'pt-br': ['brazilian_portuguese', 'pt_br', 'portuguese', 'pt'],
  es: ['spanish', 'es'],
  fr: ['french', 'fr'],
  en: ['english', 'en'],
};

async function directory(path: string): Promise<boolean> {
  return (await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }))?.isDirectory() ?? false;
}

async function readScripts(ctx: AdapterContext, root = ctx.game.installDir) {
  const { target } = ctx.project.languages;
  const gamePath = join(root, 'game');
  const tl = join(gamePath, 'tl');
  if (!(await directory(gamePath)) || !(await directory(tl))) return [];
  const targetKey = target.toLowerCase();
  const names = aliases[targetKey] ?? [targetKey.replaceAll('-', '_')];
  const baseline = root === ctx.game.installDir ? await installedPatchBaseline(root, ctx.project.id) : undefined;
  for (const name of names) {
    const prefix = 'game/tl/' + name;
    const languageRoot = join(root, prefix);
    if (!(await directory(languageRoot))) continue;
    const scripts = [];
    for (const relative of await listFiles(languageRoot)) {
      if (!relative.toLowerCase().endsWith('.rpy')) continue;
      ctx.signal.throwIfAborted();
      const file = SafeRelativePathSchema.parse(prefix + '/' + relative);
      const original = baseline ? await baseline(file) : join(root, file);
      if (!original) continue;
      const bytes = await readFile(original);
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      scripts.push({ file, text, slots: readSlots(file, text, name) });
    }
    if (scripts.some((script) => script.slots.length)) return scripts;
  }
  return [];
}

const applicable = (segment: Segment) => segment.status === 'translated' || segment.status === 'reviewed';
const originalChanged = (id: string) => Object.assign(new Error('Ren’Py original text changed: ' + id), { code: 'SOURCE_HASH_MISMATCH' });

export const renpyAdapter: Adapter = {
  manifest,
  prepareExportTarget(segment) {
    const tokens = (text: string) => JSON.stringify(extractProtectedTokens(text, 'renpy').sort());
    if (tokens(segment.source) !== tokens(segment.target)) throw new Error('Ren’Py text tags or interpolation changed.');
    encodeLiteral(segment.target);
    return segment.target;
  },
  async detect({ game }) {
    if (!(await directory(join(game.installDir, 'game'))) || !(await directory(join(game.installDir, 'renpy')))) return 0;
    const bootstrap = await lstat(join(game.installDir, 'renpy', 'bootstrap.py')).catch(() => undefined);
    return bootstrap?.isFile() ? 0.95 : 0;
  },
  async inspect(ctx) {
    const slots = (await readScripts(ctx)).flatMap((script) => script.slots);
    const choices = slots.filter(({ segment }) => segment.context.category === 'menu').length;
    const lines = slots.length - choices;
    return {
      gameId: ctx.game.id, adapterId: manifest.id, engine: { engine: 'renpy', confidence: 0.95, evidences: [] },
      protection: { verdict: 'warn', encrypted: [], anticheat: [], signed: [] },
      level: manifest.level, strategy: 'binary-diff', estimatedSegments: slots.length,
      estimatedChars: slots.reduce((n, { segment }) => n + segment.source.length, 0),
      textCoverage: [
        { kind: 'game-text', status: lines ? 'included' : 'missing', segments: lines },
        { kind: 'menu', status: choices ? 'included' : 'missing', segments: choices },
        { kind: 'scripts', status: 'unsupported' }, { kind: 'audio', status: 'unsupported' }, { kind: 'images', status: 'unsupported' },
      ],
      blockers: slots.length ? [] : [{ code: 'ADAPTER_UNAVAILABLE', message: 'Generate Ren’Py .rpy translation files for the selected language first.' }],
      warnings: ['Supports standard generated Ren’Py translation scripts. Select that language in the game to use the patch.'],
    };
  },
  async extract(ctx) {
    return (await readScripts(ctx)).flatMap((script) => script.slots.map(({ segment }) => segment));
  },
  async apply(ctx, segments) {
    const wanted = new Map(segments.filter(applicable).map((segment) => [segment.id, segment]));
    const appliedSegments = wanted.size;
    const output = join(await checkedWorkDir(ctx.game.installDir, ctx.workDir), 'applied');
    const files = [];
    for (const { file, text, slots } of await readScripts(ctx)) {
      const lines = text.split(/(?<=\n)/u);
      let changed = false;
      for (const slot of slots) {
        const segment = wanted.get(slot.segment.id);
        if (!segment) continue;
        if (sourceHash(slot.segment.source) !== segment.sourceHash) throw originalChanged(segment.id);
        wanted.delete(segment.id);
        const row = lines[slot.line]!;
        lines[slot.line] = row.replace(slot.literal, () => encodeLiteral(renpyAdapter.prepareExportTarget!(segment)));
        changed = true;
      }
      if (changed) files.push({ file, text: lines.join('') });
    }
    if (wanted.size) throw originalChanged(wanted.keys().next().value!);
    await rm(output, { recursive: true, force: true });
    for (const { file, text } of files) {
      const path = join(output, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text, { flag: 'wx', encoding: 'utf8' });
    }
    return { appliedFiles: files.map(({ file }) => file), appliedSegments, skippedSegments: segments.length - appliedSegments };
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
    const targets = segments.filter(applicable);
    const slots = (await readScripts(ctx, join(ctx.workDir, 'build'))).flatMap((script) => script.slots);
    const found = new Map(slots.map((slot) => [slot.segment.id, slot.value]));
    const issues = targets.filter((segment) => found.get(segment.id) !== segment.target).map((segment) => ({
      rule: 'encoding' as const, severity: 'error' as const, segmentId: segment.id, message: 'Ren’Py build text differs from target.',
    }));
    return { ok: !issues.length, checkedSegments: targets.length, issues };
  },
};

export default renpyAdapter;

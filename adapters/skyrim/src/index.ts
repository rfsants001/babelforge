import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { checkedWorkDir, extractProtectedTokens, installedPatchBaseline, listFiles, sourceHash } from '@babelforge/adapter-kit';
import type { Adapter, AdapterContext, AdapterManifest, ExtractedSegment, Segment, ValidationIssue } from '@babelforge/contracts';
import { readBsaTables } from './bsa.js';
import { parseMenuTable, validateMenuTarget, writeMenuTable, type MenuTable } from './menu.js';
import { parseTable, prepareTableTarget, writeTable } from './strings.js';

export const manifest: AdapterManifest = {
  id: 'skyrim-classic', name: 'Skyrim Classic', version: '0.1.0', engines: ['creation'],
  targetEncoding: 'windows-1252',
  stability: 'experimental', level: 'L2', formats: ['strings', 'dlstrings', 'ilstrings', 'skyrim-menu-table'], patchStrategies: ['binary-diff'], license: 'MIT',
};

type Table = { file: string; prefixed: boolean; items: Map<number, string> };
type Menu = { file: string; data: MenuTable };
type Resources = { tables: Table[]; menu?: Menu; menuWarning?: string };

async function regularEntries(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function getResources(ctx: AdapterContext): Promise<Resources> {
  if (ctx.project.languages.source.toLowerCase().split('-')[0] !== 'en') {
    throw new Error('Skyrim Classic currently requires English source tables');
  }
  const root = ctx.game.installDir;
  const data = (await regularEntries(root)).find((e) => e.isDirectory() && e.name.toLowerCase() === 'data')?.name;
  if (!data) return { tables: [] };
  const baseline = await installedPatchBaseline(root, ctx.project.id);
  const entries = await regularEntries(join(root, data));
  const strings = entries.find((e) => e.isDirectory() && e.name.toLowerCase() === 'strings')?.name ?? 'Strings';
  const loose = await regularEntries(join(root, data, strings));
  const tables: Table[] = [];
  for (const master of ['Skyrim', 'Update', 'Dawnguard', 'HearthFires', 'Dragonborn']) {
    if (!entries.some((e) => e.isFile() && e.name.toLowerCase() === master.toLowerCase() + '.esm')) continue;
    const names = ['STRINGS', 'DLSTRINGS', 'ILSTRINGS'].map((ext) => master + '_English.' + ext);
    const missing = new Set<string>();
    const offline = new Map<string, string>();
    const original = new Map<string, string>();
    for (const name of names) {
      const actual = loose.find((e) => e.isFile() && e.name.toLowerCase() === name.toLowerCase())?.name;
      if (actual) offline.set(name, actual);
      const file = [data, strings, actual ?? name].join('/');
      const source = baseline ? await baseline(file) : actual ? join(root, file) : null;
      if (source) original.set(name, source);
      else missing.add('strings/' + name.toLowerCase());
    }
    const archiveName = master === 'Skyrim' ? 'skyrim - interface.bsa' : master.toLowerCase() + '.bsa';
    const archive = entries.find((e) => e.isFile() && e.name.toLowerCase() === archiveName);
    const packed = missing.size && archive ? await readBsaTables(join(root, data, archive.name), missing) : new Map<string, Buffer>();
    for (const name of names) {
      ctx.signal.throwIfAborted();
      const actual = offline.get(name);
      const file = [data, strings, actual ?? name].join('/');
      const source = original.get(name);
      const raw = source ? await readFile(source) : packed.get('strings/' + name.toLowerCase());
      if (!raw) throw new Error('Missing Skyrim Classic English localization table: ' + name);
      const prefixed = !name.endsWith('.STRINGS');
      tables.push({ file, prefixed, items: parseTable(raw, prefixed) });
    }
  }
  const interfaceDir = entries.find((entry) => entry.isDirectory() && entry.name.toLowerCase() === 'interface')?.name ?? 'Interface';
  const interfaceEntries = await regularEntries(join(root, data, interfaceDir));
  const menuName = interfaceEntries.find((entry) => entry.isFile() && entry.name.toLowerCase() === 'translate_english.txt')?.name;
  const menuFile = [data, interfaceDir, menuName ?? 'Translate_ENGLISH.txt'].join('/');
  const menuSource = baseline ? await baseline(menuFile) : menuName ? join(root, menuFile) : null;
  const archive = entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === 'skyrim - interface.bsa');
  const menuArchiveKey = 'interface/translate_english.txt';
  const menu = menuSource ? await readFile(menuSource) : archive
    ? (await readBsaTables(join(root, data, archive.name), new Set([menuArchiveKey]))).get(menuArchiveKey)
    : undefined;
  if (!menu) return { tables };
  try {
    return { tables, menu: { file: menuFile, data: parseMenuTable(menu) } };
  } catch (error) {
    const menuWarning = error instanceof Error ? error.message : 'Unsupported Skyrim menu table';
    return { tables, menuWarning };
  }
}

const segmentId = (table: Table, id: number) => 'skyrim:' + table.file.toLowerCase() + '#' + id;
const applicable = (s: Segment) => s.status === 'translated' || s.status === 'reviewed';

function exportTarget(segment: Segment): string {
  if (segment.context.targetEncoding === 'utf-16le') return validateMenuTarget(segment.target);
  const target = prepareTableTarget(segment.target);
  if (target.includes('\u0000')) throw new Error('Skyrim localization tables do not allow a null character (U+0000).');
  if (target !== segment.target) {
    const before = extractProtectedTokens(segment.target, segment.tokenProfile);
    const after = extractProtectedTokens(target, segment.tokenProfile);
    if (before.length !== after.length || before.some((token, index) => token !== after[index])) {
      throw new Error('Skyrim Windows-1252 conversion would alter a protected token: ' + segment.id);
    }
  }
  return target;
}

function segmentsFrom(tables: Table[]): ExtractedSegment[] {
  return tables.flatMap((table) => [...table.items].filter(([, source]) => /\p{L}/u.test(source)).map(([id, source]) => ({
    id: segmentId(table, id), source, context: { file: table.file, key: String(id) }, tokenProfile: 'default',
  })));
}

const menuSegmentId = (menu: Menu, id: string): string => 'skyrim:' + menu.file.toLowerCase() + '#' + id;

function menuSegments(menu?: Menu): ExtractedSegment[] {
  if (!menu) return [];
  return menu.data.entries.filter((entry) => /\p{L}/u.test(entry.target) && !entry.target.includes('\t')).map((entry) => ({
    id: menuSegmentId(menu, entry.id), source: entry.target,
    context: { file: menu.file, key: entry.key, category: 'menu', targetEncoding: 'utf-16le' }, tokenProfile: 'default',
  }));
}

export const skyrimAdapter: Adapter = {
  manifest,
  prepareExportTarget: exportTarget,
  async detect({ game }) {
    const entries = await regularEntries(game.installDir);
    return entries.some((e) => e.isFile() && e.name.toLowerCase() === 'tesv.exe') ? 1 : 0;
  },
  async inspect(ctx) {
    let segments: ExtractedSegment[] = [];
    let problem = '';
    let menuCount = 0;
    let menuWarning: string | undefined;
    try {
      const resources = await getResources(ctx);
      const menu = menuSegments(resources.menu);
      menuCount = menu.length;
      menuWarning = resources.menuWarning;
      segments = [...segmentsFrom(resources.tables), ...menu];
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      problem = error instanceof Error ? error.message : 'Could not read Skyrim Classic localization tables';
    }
    return {
      gameId: ctx.game.id, adapterId: manifest.id, engine: { engine: 'creation', confidence: 1, evidences: [] },
      protection: { verdict: 'warn', encrypted: [], anticheat: [], signed: [] },
      level: manifest.level, strategy: 'binary-diff',
      estimatedSegments: segments.length, estimatedChars: segments.reduce((count, s) => count + s.source.length, 0),
      blockers: segments.length ? [] : [{ code: 'ADAPTER_UNAVAILABLE', message: problem || 'No Skyrim Classic localization tables found' }],
      textCoverage: [
        { kind: 'game-text', status: segments.length > menuCount ? 'included' : 'missing', segments: segments.length - menuCount },
        { kind: 'menu', status: menuWarning ? 'unsupported' : menuCount ? 'included' : 'missing', segments: menuCount },
        { kind: 'mods', status: 'unsupported' },
        { kind: 'scripts', status: 'unsupported' },
        { kind: 'audio', status: 'unsupported' },
        { kind: 'images', status: 'unsupported' },
      ],
      warnings: [
        'The patch replaces English text. Labels embedded in Flash files and third-party mods can override the official text.',
        ...(menuWarning ? [menuWarning] : []),
      ],
    };
  },
  async extract(ctx) {
    const resources = await getResources(ctx);
    return [...segmentsFrom(resources.tables), ...menuSegments(resources.menu)];
  },
  async apply(ctx, segments) {
    const { tables, menu } = await getResources(ctx);
    const current = new Map([...segmentsFrom(tables), ...menuSegments(menu)].map((s) => [s.id, s.source]));
    const changes = new Map<string, string>();
    const todo = segments.filter(applicable);
    for (const segment of todo) {
      const source = current.get(segment.id);
      if (source === undefined || sourceHash(source) !== segment.sourceHash) {
        throw Object.assign(new Error('A Skyrim source string changed: ' + segment.id), { code: 'SOURCE_HASH_MISMATCH' });
      }
      changes.set(segment.id, exportTarget(segment));
    }
    const outputs = tables.flatMap((table) => {
      let changed = false;
      for (const id of table.items.keys()) {
        const target = changes.get(segmentId(table, id));
        if (target === undefined) continue;
        changed = true;
        table.items.set(id, target);
      }
      return changed ? [{ file: table.file, bytes: writeTable(table.items, table.prefixed) }] : [];
    });
    if (menu) {
      const replacements = new Map<string, string>();
      for (const entry of menu.data.entries) {
        const target = changes.get(menuSegmentId(menu, entry.id));
        if (target !== undefined) replacements.set(entry.id, target);
      }
      if (replacements.size) outputs.push({ file: menu.file, bytes: writeMenuTable(menu.data, replacements) });
    }
    const root = join(await checkedWorkDir(ctx.game.installDir, ctx.workDir), 'applied');
    await rm(root, { recursive: true, force: true });
    for (const output of outputs) {
      ctx.signal.throwIfAborted();
      const dest = join(root, output.file);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, output.bytes);
    }
    return { appliedFiles: outputs.map((o) => o.file), appliedSegments: changes.size, skippedSegments: segments.length - changes.size };
  },
  async build(ctx) {
    const work = await checkedWorkDir(ctx.game.installDir, ctx.workDir);
    const from = join(work, 'applied');
    const to = join(work, 'build');
    await rm(to, { recursive: true, force: true });
    const outputs = await listFiles(from);
    for (const file of outputs) {
      ctx.signal.throwIfAborted();
      const dest = join(to, file);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(join(from, file), dest);
    }
    return { outputs, strategy: 'binary-diff' };
  },
  async verify(ctx, segments) {
    const { tables, menu } = await getResources(ctx);
    const values = new Map<string, string>();
    for (const table of tables) {
      const path = join(ctx.workDir, 'build', table.file);
      const raw = await readFile(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (!raw) continue;
      for (const [id, text] of parseTable(raw, table.prefixed)) values.set(segmentId(table, id), text);
    }
    if (menu && segments.some((s) => applicable(s) && s.context.file.toLowerCase() === menu.file.toLowerCase())) {
      const raw = await readFile(join(ctx.workDir, 'build', menu.file));
      for (const entry of parseMenuTable(raw).entries) values.set(menuSegmentId(menu, entry.id), entry.target);
    }
    const todo = segments.filter(applicable);
    const issues: ValidationIssue[] = todo.filter((s) => values.get(s.id) !== exportTarget(s)).map((s) => ({
      rule: 'encoding', severity: 'error', segmentId: s.id, message: 'Skyrim build text differs from target',
    }));
    return { ok: !issues.length, issues, checkedSegments: todo.length };
  },
};

export default skyrimAdapter;

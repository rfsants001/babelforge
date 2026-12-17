import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { installedPatchBaseline, listFiles } from '@babelforge/adapter-kit';
import {
  legacyUnrealLayout, legacyUnrealMarkers, SafeRelativePathSchema, type AdapterContext, type ExtractedSegment,
  type LegacyUnrealLayout, type GameInstall,
} from '@babelforge/contracts';
import { type Member, readText, newMember, pack, unpack } from './archive.js';
import { mapProperties, type Property } from './maps.js';
import { guiLocations, mirrorCaptions } from './gui.js';
import { movieLabels } from './movie.js';
import { fields, parseDocument } from './strings.js';

type Format = 'unreal-int' | 'unreal-lbf' | 'unreal-ibf' | 'unreal-srt' | 'unreal-bsm' | 'unreal-u' | 'unreal-swf';
type Targets = ReadonlyMap<string, string>;
interface Resource {
  file: string;
  segments: ExtractedSegment[];
  render: (targets: Targets) => Buffer;
}

const locales: Record<string, string> = {
  en: 'int', fr: 'fra', de: 'deu', it: 'ita', es: 'esn', pt: 'por', ru: 'rus', ja: 'jpn',
  pl: 'pol', zh: 'chn', ko: 'kor', nl: 'ned',
};
function locale(lang: string, engine: LegacyUnrealLayout['engine']) {
  const key = lang.toLowerCase().split('-')[0]!;
  if (engine === 'unreal-2') {
    if (key === 'es') return 'esp';
    if (key === 'de') return 'deu';
  }
  return locales[key] ?? (/^[a-z]{3}$/.test(key) ? key : undefined);
}

export async function identify(game: GameInstall, files?: string[]) {
  if (basename(game.installDir).toLowerCase() === 'mp') return;
  const paths = files ?? await listFiles(game.installDir);
  const layout = legacyUnrealLayout(game.executables.length ? game.executables : paths);
  if (!layout) return;
  const lower = new Set(paths.map(p => p.toLowerCase()));
  const groups = legacyUnrealMarkers(layout, paths.map(p => p.split('/')[0]!));
  const matched = groups.some(group => group.every(m => m.kind === 'file'
    ? lower.has(m.path) : paths.some(p => p.toLowerCase().startsWith(m.path.toLowerCase() + '/'))));
  return matched ? layout : undefined;
}

const excluded = /(?:^|\/)(?:mp|mpgame|multiplayer|\.babelforge[^/]*|backup|backups|redist|_commonredist|saved|mods)(?:\/|$)/i;
const tools = /^(?:editor|unrealed|scriptcompiler|uweb|ipdrv|d3ddrv|windrv|unrealbuildtool|unrealfrontend|unrealeditor|lightmass|unreallightmass|unrealscript|swarmagent|udkeditor)\./i;
const displayConfig = /^(?:Quests|Manual|Plasmids|Bindings|NarrativeCollectible|Weapons|Spawning|Research)(?:_perobjectconfig)?\.ini$/i;

function formatOf(file: string, layout: LegacyUnrealLayout, lang: string): Format | undefined {
  const path = file.toLowerCase();
  const name = path.split('/').pop()!;
  if (excluded.test(path)) return;
  const inside = layout.content && path.startsWith(layout.content + '/');
  if (layout.content && lang === 'int' && !layout.content.startsWith('contentbaked')) {
    if (inside && path.includes('/flashmovies/') && name.endsWith('.swf')) return 'unreal-swf';
    if (/^(?:sp\/)?builds\/(?:release|binaries)\/[\w.-]+game\.u$/.test(path)) return 'unreal-u';
  }
  if (inside) {
    if (name.startsWith('localized') && name.endsWith(lang + '.lbf')) return 'unreal-lbf';
    if (lang === 'int' && name === 'configini.ibf') return 'unreal-ibf';
    if (lang === 'int' && path.includes('/maps/') && name.endsWith('.bsm') &&
        !/_(?!int\.)[a-z]{3}\.bsm$/.test(name)) return 'unreal-bsm';
  }
  const localized = ('/' + path).includes('/localization/' + lang + '/');
  if (name.endsWith('.srt') && (localized || name.endsWith('_' + lang + '.srt') || name.endsWith('.' + lang + '.srt'))) {
    return 'unreal-srt';
  }
  if (!name.endsWith('.' + lang) || tools.test(name)) return;
  if (localized || (layout.engine === 'unreal-2' && (inside || /^(?:system|(?:sp\/)?builds\/(?:binaries|release))\/[^/]+$/.test(path)))) {
    return 'unreal-int';
  }
}

async function readSmall(path: string) {
  if ((await stat(path)).size > 32 * 1024 * 1024) throw new Error('Unreal localization file exceeds 32 MiB.');
  return readFile(path);
}

interface OverlayInput {
  file: string;
  path: string;
  format: 'unreal-bsm' | 'unreal-u' | 'unreal-swf';
}

// Let the game perform localized lookups. Never patch compiled script
// or map data for text. Only create overrides for unambiguous, changed keys.
async function overrides(inputs: OverlayInput[], file: string, members: Member[], signal: AbortSignal, warnings: string[]) {
  const existing = new Map(members.map(m => [m.name.toLowerCase(), m]));
  const gui = existing.get('gui.int');
  const known = new Set<string>();
  if (gui) {
    for (const field of fields(readText(gui.data, gui.compact ? 'utf-16le' : 'windows-1252').text)) {
      known.add((field.section + '/' + field.key).toLowerCase());
    }
  }
  const unique = new Map<string, (Property & { format: Format }) | null>();
  let failed = 0;
  for (const { path, format } of inputs) {
    signal.throwIfAborted();
    let entries: Property[];
    try {
      if (format === 'unreal-swf') {
        const section = basename(path).slice(0, -4);
        if (!/^[\w.-]+$/.test(section)) continue;
        entries = movieLabels(section, await readSmall(path)).map(({ key, value }) => ({ pkg: 'Gui', object: section, key, value }));
      } else entries = await mapProperties(path, signal);
    } catch {
      signal.throwIfAborted();
      failed++;
      continue;
    }
    for (const entry of entries) {
      if (!/^[\w.-]{1,200}$/.test(entry.pkg)) continue;
      const name = entry.pkg.toLowerCase() + '.int';
      if (existing.has(name) && (name !== 'gui.int' || known.has((entry.object + '/' + entry.key).toLowerCase()))) continue;
      const key = [entry.pkg, entry.object, entry.key].join('/').toLowerCase();
      if (!unique.has(key)) unique.set(key, { ...entry, format });
      else if (unique.get(key)?.value !== entry.value) unique.set(key, null);
    }
  }
  if (failed) warnings.push('Unsupported or unreadable map packages or movies: ' + failed);
  const compact = members[0]!.compact;
  const wide = members[0]!.header[2] === 0;
  const totals = new Map<Format, number>();
  const rows: { member: string; section: string; doc: ReturnType<typeof parseDocument> }[] = [];
  let conflicts = 0;
  for (const entry of unique.values()) {
    if (!entry) { conflicts++; continue; }
    const member = existing.get(entry.pkg.toLowerCase() + '.int')?.name ?? entry.pkg + '.int';
    const raw = entry.array ? entry.value : '"' + entry.value.replaceAll('"', '\\"') + '"';
    const ini = '[' + entry.object + ']\r\n' + entry.key + '=' + raw + '\r\n';
    const doc = parseDocument(file, member, Buffer.from(ini, 'utf16le'), 'utf-16le');
    if (!doc.slots.length) continue;
    totals.set(entry.format, (totals.get(entry.format) ?? 0) + doc.slots.length);
    rows.push({ member, section: entry.object, doc });
  }
  if (conflicts) warnings.push('Conflicting localization fields skipped: ' + conflicts);
  return {
    totals,
    segments: rows.flatMap(r => r.doc.slots.map(s => s.segment)),
    merge(out: Member[], targets: Targets) {
      const docs = new Map<string, Map<string, string[]>>();
      for (const { member, section, doc } of rows) {
        if (!doc.slots.some(({ segment: s }) => targets.has(s.id) && targets.get(s.id) !== s.source)) continue;
        let sections = docs.get(member);
        if (!sections) docs.set(member, sections = new Map());
        let lines = sections.get(section);
        if (!lines) sections.set(section, lines = []);
        const text = doc.render(targets).toString('utf16le');
        lines.push(text.slice(text.indexOf('\n') + 1));
      }
      for (const [name, sections] of docs) {
        const current = out.find(m => m.name === name);
        const parsed = current ? readText(current.data, compact ? 'utf-16le' : 'windows-1252') : undefined;
        let text = parsed?.text ?? (compact ? '' : '\ufeff');
        for (const [section, lines] of sections) {
          const header = '[' + section + ']';
          const at = text.toLowerCase().indexOf(header.toLowerCase());
          if (at < 0) text += '\r\n' + header + '\r\n' + lines.join('');
          else {
            const end = at + header.length;
            text = text.slice(0, end) + '\r\n' + lines.join('') + text.slice(end);
          }
        }
        if (current && parsed) current.data = parsed.encode(text);
        else out.push(newMember(name, Buffer.from(text, 'utf16le'), wide, compact));
      }
    },
  };
}

export async function readCatalog(ctx: AdapterContext, built?: string) {
  const files = await listFiles(ctx.game.installDir);
  const layout = await identify(ctx.game, files);
  if (!layout) throw new Error('Unrecognized legacy Unreal installation.');
  const root = built ?? ctx.game.installDir;
  const baseline = built ? undefined : await installedPatchBaseline(root, ctx.project.id);
  const lang = locale(ctx.project.languages.source, layout.engine);
  const resources: Resource[] = [];
  const totals = new Map<Format, number>();
  const warnings: string[] = [];
  const inputs = [];
  const maps: OverlayInput[] = [];
  const layouts: Set<string>[] = [];
  const localeNames = new Set<string>();
  for (const relative of lang ? (built ? await listFiles(root) : files) : []) {
    ctx.signal.throwIfAborted();
    const sibling = /^contentbaked\/pc\/localized(deu|esp|fra|ita)\.lbf$/i.exec(relative)?.[1]?.toLowerCase();
    if (lang === 'int' && layout.content === 'contentbaked/pc' && sibling && !localeNames.has(sibling)) {
      localeNames.add(sibling);
      try {
        const bytes = await readSmall(join(root, SafeRelativePathSchema.parse(relative)));
        layouts.push(guiLocations(bytes));
      } catch {
        warnings.push('Skipped unreadable reference menu layout: ' + sibling);
      }
    }
    const format = formatOf(relative, layout, lang!);
    if (!format) continue;
    const file = SafeRelativePathSchema.parse(relative);
    const path = baseline ? await baseline(file) : join(root, file);
    if (!path) continue;
    if (format === 'unreal-bsm' || format === 'unreal-u' || format === 'unreal-swf') maps.push({ file, path, format });
    else inputs.push({ file, path, format });
  }
  let usedMaps = false;
  const ascii = layout.engine === 'unreal-3' ? 'utf-8' : 'windows-1252';
  for (const { file, path, format } of inputs) {
    ctx.signal.throwIfAborted();
    const bytes = await readSmall(path);
    if (format === 'unreal-lbf' || format === 'unreal-ibf') {
      const members = unpack(bytes);
      const config = format === 'unreal-ibf';
      const parts = members.map(m => {
        const selected = config ? displayConfig.test(m.name) : m.name.toLowerCase().endsWith('.' + lang) && !tools.test(m.name);
        return { member: m, doc: selected ? parseDocument(file, m.name, m.data, m.compact ? 'utf-16le' : ascii, config) : undefined };
      });
      const segments = parts.flatMap(p => p.doc?.slots.map(s => s.segment) ?? []);
      totals.set(format, (totals.get(format) ?? 0) + segments.length);
      const main = file.toLowerCase() === layout.content + '/localizedint.lbf';
      const supplement = main && maps.length ? await overrides(maps, file, members, ctx.signal, warnings) : undefined;
      if (supplement) {
        usedMaps = true;
        for (const [key, n] of supplement.totals) totals.set(key, n);
        segments.push(...supplement.segments);
      }
      resources.push({
        file, segments,
        render(targets) {
          const out = parts.map(({ member, doc }) => doc ? { ...member, data: doc.render(targets) } : member);
          if (main && layouts.length >= 2) {
            const gui = members.findIndex(m => m.name.toLowerCase() === 'gui.int');
            if (gui >= 0) mirrorCaptions(members[gui]!, out[gui]!, layouts);
          }
          supplement?.merge(out, targets);
          return pack(out);
        },
      });
    } else {
      const doc = parseDocument(file, '', bytes, ascii);
      const segments = doc.slots.map(s => s.segment);
      totals.set(format, (totals.get(format) ?? 0) + segments.length);
      resources.push({ file, segments, render: doc.render });
    }
  }
  if (maps.length && !usedMaps) warnings.push('Map localization requires a matching English bundle.');
  const segments = resources.flatMap(r => r.segments);
  if (new Set(segments.map(s => s.id)).size !== segments.length) throw new Error('Ambiguous Unreal localization keys.');
  const formatCoverage = [...totals].map(([format, segments]) => ({ format, segments }));
  const movies = maps.filter(m => m.format === 'unreal-swf');
  return { layout, resources, segments, formatCoverage, warnings, movies };
}

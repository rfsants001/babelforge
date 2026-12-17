import { sourceHash, extractProtectedTokens } from '@babelforge/adapter-kit';
import type { ExtractedSegment, Segment } from '@babelforge/contracts';
import { type Encoding, encodeText, readText } from './archive.js';

export interface Slot {
  start: number;
  end: number;
  quoted: boolean | 'escaped';
  segment: ExtractedSegment;
}

export interface Field {
  section: string;
  key: string;
  start: number;
  end: number;
}

export function* fields(text: string): Generator<Field> {
  let section = '';
  for (const line of text.matchAll(/[^\r\n]+/g)) {
    const value = line[0].trim();
    if (!value || /^(?:[;#]|\/\/)/.test(value)) continue;
    const header = /^\[([^\]]+)\]/.exec(value);
    if (header) { section = header[1]!.trim(); continue; }
    const eq = line[0].indexOf('=');
    if (eq <= 0) continue;
    const key = line[0].slice(0, eq).trim();
    if (!key || key.length > 512) continue;
    const raw = line[0].slice(eq + 1);
    const start = line.index + eq + 1 + raw.length - raw.trimStart().length;
    yield { section, key, start, end: start + raw.trim().length };
  }
}

const scriptKeys = /^(?:class|object|name|hintname|type|package|filename|command|commandstring|help(cmd|usage)|font(name)?|keyname|sound(name|unit)?|movie(name)?|path|texture|icon|url|map(name)?|guid|id|.*(?:class|archetype|assetpath|filename|soundcue))$/i;
const configFields = /^(?:(?:level|creator)?friendlyname|description|(?:completed)?(?:objective)?description|flavordescription|questhints|entry(?:pc)?|useverbtext|text|localizedcommandstring|subtitle|title|(?:complete|objective)message|topictype)$/i;
const nestedFields = /^(?:text(?:pc)?|extendedtext|researchtiptext|friendlyname|item(?:name|description|category)|checkpointdisplay(?:string|description)|commandname|(?:keyboard|mouse)buttonname|displayname|localizedspeakername|menuitemname|speaker|label|title|description|caption|message|subtitle|hint|(?:display|tooltip|message|button)text|value|name(?:text)?)$/i;

function visible(value: string) {
  if (!value || /^(?:true|false|none|null|[+-]?\d+(?:\.\d+)?|https?:\/\/\S+|(?:\w+)'[^']+'|[A-Za-z0-9_]+(?:[./\\][A-Za-z0-9_-]+)+)$/i.test(value)) return false;
  return /\p{L}/u.test(value.replace(/<[^<>\r\n]*>|\\[nrtNRT]|%[\w]+|\{[^{}]*\}/g, ''));
}

function category(file: string, key: string): ExtractedSegment['context']['category'] & string {
  if (/subtitle|dialog|speech|speaker|(?:^|[./])srt$|entry(?:pc)?\b/i.test(file + '/' + key)) return 'dialogue';
  if (/menu|(?:^|[/_.])(?:gui|ui|hud|gfx)|button|label|options|frontend/i.test(file + '/' + key)) return 'menu';
  return 'description';
}

export function makeSegment(file: string, key: string, source: string, encoding: Encoding, scene: string): ExtractedSegment {
  return {
    id: 'unreal:' + sourceHash(JSON.stringify([file.toLowerCase(), key])).slice(0, 32),
    source, context: { file, key, scene, targetEncoding: encoding, category: category(scene, key) },
    tokenProfile: 'unreal',
  };
}

function subtitleFields(text: string): Field[] {
  const result: Field[] = [];
  let cue = '';
  let lineNumber = 0;
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    const line = match[0].trim();
    if (!line) { cue = ''; continue; }
    if (/^\d{1,3}:\d\d:\d\d[,.]\d{3}\s*-->\s*\d{1,3}:\d\d:\d\d[,.]\d{3}/.test(line)) {
      cue = line;
      lineNumber = 0;
    } else if (cue) {
      const start = match.index + match[0].indexOf(line);
      result.push({ section: cue, key: 'subtitle' + lineNumber++, start, end: start + line.length });
    }
  }
  return result;
}

/** Split Unreal properties into editable spans, leaving record syntax and identifiers untouched. */
export function parseDocument(file: string, member: string, bytes: Buffer, ascii: Encoding, config = false) {
  const { text, encoding, encode } = readText(bytes, ascii);
  const name = member || file.split('/').pop()!;
  const slots: Slot[] = [];
  const occurrences = new Map<string, number>();
  const subtitles = /\.srt$/i.test(name);
  for (const { section, key, start, end } of subtitles ? subtitleFields(text) : fields(text)) {
    if (config ? !configFields.test(key) : scriptKeys.test(key)) continue;
    const base = [member, section, key].map(encodeURIComponent).join('/');
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    function add(from: number, to: number, quoted: boolean | 'escaped', part = '') {
      const raw = text.slice(from, to);
      const value = quoted === 'escaped' ? raw.replace(/&bs;\\(["'])/g, '$1') : quoted ? raw.replaceAll('\\"', '"') : raw;
      if (!visible(value)) return;
      const id = base + '#' + occurrence + part;
      const segment = makeSegment(file, id, value, encoding, name);
      slots.push({ start: from, end: to, quoted, segment });
    }
    const raw = text.slice(start, end);
    if (!raw || raw === '()') continue;
    if (!subtitles && /^\(\s*(?:\(|"|[\w.]+\s*=)/.test(raw)) {
      // UE3 cooked localization wraps fields in backslash-quoted strings.
      // Inner apostrophes and quotes use &bs; and are part of the text.
      if (ascii === 'utf-8' && raw.includes('=\\"')) {
        let part = 0;
        for (const m of raw.matchAll(/(?:^|[,(])\s*(\w+)\s*=\s*\\"(.*?)(?<!&bs;)\\"\s*(?=[)]|,\s*\w+\s*=)/g)) {
          const field = m[1]!;
          if (!nestedFields.test(field) || /^(?:value|name)$/i.test(field)) continue;
          const from = start + m.index + m[0].indexOf('"') + 1;
          add(from, from + m[2]!.length, 'escaped', '/' + field + '#' + part++);
        }
        continue;
      }
      // A single row can contain thousands of Text/Speaker tuples.
      let index = 0;
      for (const m of raw.matchAll(/(?:^|[,(])\s*(?:([\w.]+)\s*=\s*)?"((?:[^"\\]|\\.)*)"\s*(?=[,)])/g)) {
        const field = m[1];
        if (field && !nestedFields.test(field)) continue;
        const from = start + m.index + m[0].indexOf('"') + 1;
        add(from, from + m[2]!.length, true, '/' + (field ?? 'item') + '#' + index++);
      }
      continue;
    }
    const quoted = !subtitles && raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2;
    add(start + Number(quoted), end - Number(quoted), quoted);
  }
  return {
    slots,
    render(targets: ReadonlyMap<string, string>): Buffer {
      const fragments: string[] = [];
      let offset = 0;
      for (const { start, end, quoted, segment } of slots) {
        const replacement = targets.get(segment.id);
        if (replacement === undefined || replacement === segment.source) continue;
        const value = quoted === 'escaped' ? replacement.replace(/["']/g, char => '&bs;\\' + char) : quoted ? replacement.replaceAll('"', '\\"') : replacement;
        fragments.push(text.slice(offset, start), value);
        offset = end;
      }
      if (!offset) return bytes;
      fragments.push(text.slice(offset));
      return encode(fragments.join(''));
    },
  };
}

export function prepareExportTarget(segment: Segment): string {
  const { target, source } = segment;
  if (!target.trim() || /[\r\n\0]/.test(target)) throw new Error('Unreal values must stay on one non-empty line.');
  const protectedText = (value: string) => JSON.stringify(extractProtectedTokens(value, 'unreal'));
  if (protectedText(source) !== protectedText(target)) throw new Error('Unreal markup or placeholders changed.');
  if (segment.context.targetEncoding === 'windows-1252') encodeText(target, 'windows-1252');
  return target;
}

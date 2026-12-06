import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = dirname(fileURLToPath(import.meta.url));
const GAME = join(ROOT, 'game');
const TEXT = join(GAME, 'data', 'text');

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const dialogue = readJson(join(TEXT, 'dialogue.json'));
const ui = readJson(join(TEXT, 'ui.json'));
const items = readJson(join(TEXT, 'items.json'));

// Every translatable string: dialogue text, ui values, item names and descriptions.
const translatable = [
  ...dialogue.flatMap((scene) => scene.lines.map((line) => line.text)),
  ...Object.values(ui),
  ...items.flatMap((item) => [item.name, item.description]),
];

const allText = translatable.join('\n');

describe('fixture-json content', () => {
  it('has at least 60 translatable strings', () => {
    expect(translatable.length).toBeGreaterThanOrEqual(60);
  });

  it.each([
    ['{player}', '{player}'],
    ['{count}', '{count}'],
    ['%d', '%d'],
    ['%s', '%s'],
    ['%1$s', '%1$s'],
    ['%2$s', '%2$s'],
    ['<b> tag', '<b>'],
    ['</b> tag', '</b>'],
    ['[color=red] tag', '[color=red]'],
    ['[/color] tag', '[/color]'],
    ['double quote', '"'],
    ['apostrophe', "'"],
  ])('contains token: %s', (_label, token) => {
    expect(allText).toContain(token);
  });

  it('contains a newline escape inside a string', () => {
    expect(translatable.some((s) => s.includes('\n'))).toBe(true);
  });

  it('contains an empty string', () => {
    expect(translatable.some((s) => s === '')).toBe(true);
  });

  it('contains a whitespace-only string', () => {
    expect(translatable.some((s) => s.trim() === '' && s.length > 0)).toBe(true);
  });

  it('contains a text longer than 200 characters', () => {
    expect(translatable.some((s) => s.length > 200)).toBe(true);
  });

  it.each(['Aria', 'Doran', 'Velmora'])('repeats the proper name %s', (name) => {
    const occurrences = allText.split(name).length - 1;
    expect(occurrences).toBeGreaterThanOrEqual(2);
  });

  it('keeps the signature file consistent', () => {
    expect(readJson(join(GAME, 'babelforge-fixture.json'))).toEqual({
      engine: 'fixture-json',
      version: '1.0.0',
      title: 'Fixture Quest',
      textDir: 'data/text',
    });
  });

  it('writes stable formatting (2-space JSON, trailing newline)', () => {
    for (const file of [
      join(GAME, 'babelforge-fixture.json'),
      join(TEXT, 'dialogue.json'),
      join(TEXT, 'ui.json'),
      join(TEXT, 'items.json'),
    ]) {
      const raw = readFileSync(file, 'utf8');
      expect(raw.charCodeAt(0)).not.toBe(0xfeff);
      expect(raw.endsWith('\n')).toBe(true);
      expect(raw).toBe(`${JSON.stringify(JSON.parse(raw), null, 2)}\n`);
    }
  });
});

describe('baseline.sha256', () => {
  const lines = readFileSync(join(ROOT, 'baseline.sha256'), 'utf8').trimEnd().split('\n');
  const entries = lines.map((line) => {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    expect(match, `malformed line: ${line}`).not.toBeNull();
    return { hash: match[1], path: match[2] };
  });

  it('lists files in sorted order', () => {
    const paths = entries.map((e) => e.path);
    expect([...paths].sort()).toEqual(paths);
  });

  it('matches the sha256 of every listed file', () => {
    for (const { hash, path } of entries) {
      const file = join(GAME, path);
      expect(existsSync(file), `missing ${path}`).toBe(true);
      const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
      expect(actual, path).toBe(hash);
    }
  });

  it('lists every file under game/', () => {
    const walk = (dir, prefix = '') =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? walk(join(dir, entry.name), `${prefix}${entry.name}/`)
          : [`${prefix}${entry.name}`],
      );
    expect(entries.map((e) => e.path).sort()).toEqual(walk(GAME).sort());
  });
});

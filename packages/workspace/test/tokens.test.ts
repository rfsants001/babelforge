import { describe, expect, it } from 'vitest';
import {
  compareProtectedTokens,
  extractProtectedTokens,
  getTokenProfile,
  registerTokenProfile,
} from '../src/index.js';

const cases: [string, string, string[]][] = [
  ['no tokens', 'Hello world', []],
  ['empty', '', []],
  ['accents and emoji', 'Olá, açaí 🎮 é bom', []],
  ['LF', 'a\nb', ['\n']],
  ['CRLF is one token', 'a\r\nb', ['\r\n']],
  ['CR', 'a\rb', ['\r']],
  ['two LF', 'a\n\nb', ['\n', '\n']],
  ['literal \\n', 'a\\nb', ['\\n']],
  ['literal \\t', 'a\\tb', ['\\t']],
  ['literal \\r', 'a\\rb', ['\\r']],
  ['literal vs real newline', 'a\\n\nb', ['\\n', '\n']],
  ['template literal', 'Hi ${name}!', ['${name}']],
  ['mustache', 'Hi {{player}}', ['{{player}}']],
  ['mustache is not also brace', '{{x}}', ['{{x}}']],
  ['brace', 'Hi {name}', ['{name}']],
  ['brace numeric', '{0} of {1}', ['{0}', '{1}']],
  ['unbalanced open', 'Hello {oops', []],
  ['unbalanced close', 'Hello oops}', []],
  ['empty braces', 'a {} b', ['{}']],
  ['printf %s', 'Hi %s', ['%s']],
  ['printf %d %i %f', '%d %i %f', ['%d', '%i', '%f']],
  ['printf positional', '%1$s then %2$d', ['%1$s', '%2$d']],
  ['printf width/precision', '%5.2f and %-10s', ['%5.2f', '%-10s']],
  ['percent literal excluded', '100%% sure', []],
  ['%1$s and %%', '%1$s and %%', ['%1$s']],
  ['%%s is not %s', '%%s', []],
  ['lone percent', '50% off', []],
  ['html tag pair', '<b>bold</b>', ['<b>', '</b>']],
  ['html br', 'a<br/>b', ['<br/>']],
  ['html with attrs', '<a href="x">y</a>', ['<a href="x">', '</a>']],
  ['tag with brace', '<b>{name}</b>', ['<b>', '{name}', '</b>']],
  ['not a tag', '1 < 2 and 3 > 2', []],
  ['bbcode', '[b]x[/b]', ['[b]', '[/b]']],
  ['bbcode color', '[color=red]x[/color]', ['[color=red]', '[/color]']],
  ['not bbcode', '[ 1 ] and [123]', []],
  ['mixed', 'Dear {{user}},\n%s items <i>left</i> [b]now[/b]\\n', ['{{user}}', '\n', '%s', '<i>', '</i>', '[b]', '[/b]', '\\n']],
  ['order of occurrence', '%s {a} ${b}', ['%s', '{a}', '${b}']],
  ['template with brace inside', '${a}{b}', ['${a}', '{b}']],
];

describe('extractProtectedTokens (default)', () => {
  it.each(cases)('%s', (_name, text, expected) => {
    expect(extractProtectedTokens(text)).toEqual(expected);
    expect(extractProtectedTokens(text, 'default')).toEqual(expected);
  });

  it('unknown/unregistered profiles fall back to default', () => {
    expect(extractProtectedTokens('{x}', 'rpgmaker')).toEqual(['{x}']);
    expect(getTokenProfile('unknown').name).toBe('default');
  });

  it('protects Ren’Py field access, formatting and escaped delimiters', () => {
    expect(extractProtectedTokens('Hello [player.name!q], [score:.2f] [[ {b}text{/b}', 'renpy'))
      .toEqual(['[player.name!q]', '[score:.2f]', '[[', '{b}', '{/b}']);
  });

  it('registry is extensible', () => {
    registerTokenProfile({
      name: 'test-profile',
      rules: [{ name: 'color', pattern: /\\C\[\d+\]/ }], // sem flag g: normalizada
    });
    expect(extractProtectedTokens('\\C[2]hi \\C[0]', 'test-profile')).toEqual(['\\C[2]', '\\C[0]']);
    expect(getTokenProfile('test-profile').rules).toHaveLength(1);
  });

  it('ignores zero-length matches', () => {
    registerTokenProfile({ name: 'zero', rules: [{ name: 'z', pattern: /x*/g }] });
    expect(extractProtectedTokens('abc', 'zero')).toEqual([]);
  });
});

describe('compareProtectedTokens', () => {
  it('equal multiset, different order -> ok', () => {
    expect(compareProtectedTokens('{a} and {b}', '{b} e {a}')).toEqual({ ok: true, missing: [], extra: [] });
  });
  it('no tokens either side -> ok', () => {
    expect(compareProtectedTokens('hi', 'oi').ok).toBe(true);
  });
  it('missing token', () => {
    expect(compareProtectedTokens('Hi {name}\n', 'Oi\n')).toEqual({ ok: false, missing: ['{name}'], extra: [] });
  });
  it('extra token', () => {
    expect(compareProtectedTokens('Hi', 'Oi %s')).toEqual({ ok: false, missing: [], extra: ['%s'] });
  });
  it('duplicate counts matter', () => {
    expect(compareProtectedTokens('{a} {a}', '{a}')).toEqual({ ok: false, missing: ['{a}'], extra: [] });
    expect(compareProtectedTokens('{a}', '{a} {a}')).toEqual({ ok: false, missing: [], extra: ['{a}'] });
  });
  it('mangled token reports both sides', () => {
    expect(compareProtectedTokens('{{player}}', '{player}')).toEqual({
      ok: false,
      missing: ['{{player}}'],
      extra: ['{player}'],
    });
  });
  it('literal \\n vs real newline differ', () => {
    expect(compareProtectedTokens('a\\nb', 'a\nb').ok).toBe(false);
  });
});

it('does not read natural-language percentages as printf placeholders', () => {
  expect(extractProtectedTokens('12% said yes, 8% disseram não.')).toEqual([]);
  expect(extractProtectedTokens('Remaining: % d, score=%04d, player=%sName')).toEqual(['% d', '%04d', '%s']);
});

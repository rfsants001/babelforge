import { protectedTokenRanges } from '@babelforge/workspace';
import type { Segment } from '@babelforge/contracts';

const vowels: Readonly<Record<string, string>> = { a: 'aa', e: 'ee', i: 'ii', o: 'oo', u: 'uu' };

/** Marks lines and stresses UI width, while carrying each recognized game token through literally. */
export function pseudolocalize(segment: Segment): string {
  let wide = 0;
  const stretch = (text: string) => text.replace(/[aeiou\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/giu, (char) => {
    const expanded = vowels[char.toLowerCase()];
    if (!expanded) return ++wide % 3 === 0 ? char + char : char;
    return char === char.toUpperCase() ? expanded.toUpperCase() : expanded;
  });
  let cursor = 0;
  let result = '';
  for (const token of protectedTokenRanges(segment.source, segment.tokenProfile)) {
    result += stretch(segment.source.slice(cursor, token.start)) + token.text;
    cursor = token.end;
  }
  return '~ ' + result + stretch(segment.source.slice(cursor)) + ' ~';
}

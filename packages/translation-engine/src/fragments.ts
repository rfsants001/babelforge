import type { Segment } from '@babelforge/contracts';
import { compareProtectedTokens, extractProtectedTokens, protectedTokenRanges } from '@babelforge/workspace';

interface Fragment {
  before: string;
  after: string;
  segment?: Segment;
}

/** Removes model padding only when the fragment retains its complete protected token set. */
export function normalizeFragmentTarget(fragment: Segment, target: string): string | undefined {
  const trimmed = target.trim();
  if (!trimmed) return undefined;
  if (compareProtectedTokens(fragment.source, trimmed, fragment.tokenProfile).ok) return trimmed;
  if (trimmed !== target && compareProtectedTokens(fragment.source, target, fragment.tokenProfile).ok) return target;
  return undefined;
}

/** Splits a long field without sending whitespace by itself or cutting a protected token. */
export function splitText(segment: Segment, limit: number): Fragment[] {
  const { source } = segment;
  const unsafeCut = new Uint8Array(source.length + 1);
  const ranges = protectedTokenRanges(source, segment.tokenProfile);
  for (const token of ranges) unsafeCut.fill(1, token.start + 1, token.end);
  const safeCut = (position: number): boolean =>
    !unsafeCut[position] && !/^[\uDC00-\uDFFF]$/u.test(source.charAt(position));

  const { maxLength: _fieldLimit, ...context } = segment.context;
  void _fieldLimit;
  const fragments: Fragment[] = [];
  for (let start = 0; start < source.length;) {
    let end = Math.min(start + limit, source.length);
    if (end < source.length) {
      // Prefer whole paragraphs, then words, keeping at least half of the requested size.
      const lower = start + Math.floor(limit / 2);
      const choices = [/(?:\r|\n)/u, /\s/u];
      const candidate = choices.find((boundary) => {
        for (let i = end; i > lower; i--) {
          if (safeCut(i) && boundary.test(source.charAt(i - 1))) {
            end = i;
            return true;
          }
        }
        return false;
      });
      if (!candidate) {
        while (end > start && !safeCut(end)) end--;
        if (end === start) {
          // A protected token larger than a request is kept locally as a literal.
          const token = ranges.find((range) => range.start === start);
          if (!token) throw new Error('Cannot split a protected translation field');
          fragments.push({ before: token.text, after: '' });
          start = token.end;
          continue;
        }
      }
    }
    const raw = source.slice(start, end);
    const body = raw.trim();
    if (!body) fragments.push({ before: raw, after: '' });
    else {
      const offset = raw.length - raw.trimStart().length;
      const tokens = extractProtectedTokens(body, segment.tokenProfile);
      if (tokens.length === 1 && tokens[0] === body) fragments.push({ before: raw, after: '' });
      else fragments.push({
        before: raw.slice(0, offset),
        after: raw.slice(offset + body.length),
        segment: { ...segment, id: `${segment.id}#fragment:${fragments.length + 1}`, source: body, target: '', protectedTokens: tokens, context },
      });
    }
    start = end;
  }
  return fragments;
}

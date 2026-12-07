import type { Segment } from '@babelforge/contracts';

export function seg(n: number, over: Partial<Segment> = {}): Segment {
  return {
    id: `f:${n}`,
    source: `Line ${n} {x}`,
    context: { file: 'f.json' },
    tokenProfile: 'default',
    sourceHash: 'a'.repeat(64),
    protectedTokens: ['{x}'],
    target: '',
    status: 'untranslated',
    ...over,
  };
}

export const segs = (count: number): Segment[] => Array.from({ length: count }, (_, i) => seg(i + 1));

export const baseCtx = { sourceLang: 'en', targetLang: 'pt-BR', glossary: [], characters: [] };

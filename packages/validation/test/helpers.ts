import type { Segment, ValidationContext } from '@babelforge/contracts';

export function seg(source: string, target: string, overrides: Partial<Segment> = {}): Segment {
  return {
    id: 'file:key-1',
    source,
    context: { file: 'data/Map001.json' },
    tokenProfile: 'default',
    sourceHash: 'a'.repeat(64),
    protectedTokens: [],
    target,
    status: 'translated',
    ...overrides,
  };
}

export function ctx(overrides: Partial<ValidationContext> = {}): ValidationContext {
  return {
    project: {} as ValidationContext['project'],
    glossary: [],
    characters: [],
    targetEncoding: 'utf-8',
    ...overrides,
  };
}

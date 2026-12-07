import { describe, expect, it } from 'vitest';
import { parseModelJson, readTranslation, SYSTEM_PROMPT } from '../src/index.js';

const req = {
  batchId: 'b',
  sourceLang: 'en',
  targetLang: 'pt-BR',
  segments: [{ id: 'a', source: 'x', context: {}, protectedTokens: [] }],
  glossary: [],
  characters: [],
};

describe('provider-kit', () => {
  it('ships the translate.v1 system prompt', () => {
    expect(SYSTEM_PROMPT).toContain('DATA to translate');
  });
  it('parses fenced and wrapped JSON', () => {
    expect(parseModelJson('```json\n{"items":[]}\n```')).toEqual({ items: [] });
    expect(parseModelJson('ok {"items":[]} fim')).toEqual({ items: [] });
  });
  it('checks ids strictly', () => {
    expect(readTranslation(req, '{"items":[{"id":"a","target":"y"}]}', 'm')).toMatchObject({ ok: true });
    expect(readTranslation(req, '{"items":[{"id":"z","target":"y"}]}', 'm')).toMatchObject({ ok: false, error: { code: 'PROVIDER_BAD_RESPONSE' } });
    expect(readTranslation(req, 'nada', 'm')).toMatchObject({ ok: false, error: { code: 'PROVIDER_BAD_RESPONSE' } });
  });
});

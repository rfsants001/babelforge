import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TranslationProvider } from '@babelforge/contracts';
import { createMockProvider } from '@babelforge/provider-mock';
import { createRuntime } from '../src/index.js';
import { loadSegmentsForTest } from './segments.js';

const here = dirname(fileURLToPath(import.meta.url));
const GAME = join(here, '../../../fixtures/fixture-game-json/game');
const FIX = 'dialogue:/2/lines/3/text';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'bf-review-'));
});
afterAll(() => rm(root, { recursive: true, force: true }));

function setup(name: string, extra: Record<string, TranslationProvider> = {}) {
  const dir = join(root, name);
  const providers: Record<string, TranslationProvider> = {
    mock: createMockProvider(),
    reviewer: createMockProvider({ reviewFixIds: [FIX] }),
    ...extra,
  };
  const runtime = createRuntime({ dbPath: ':memory:', logLevel: 'error', providerFactory: (id) => providers[id] });
  return { dir, runtime, pipeline: runtime.pipeline };
}

describe('review stage (T-053)', () => {
  it('is a no-op without a reviewer', async () => {
    const { dir, runtime, pipeline } = setup('noop');
    try {
      const r = await pipeline.run({ projectDir: dir, gamePath: GAME, provider: 'mock', to: 'validate' });
      expect(r.ok && r.value.review).toBeUndefined();
      expect((await loadSegmentsForTest(dir)).some((s) => s.aiReview)).toBe(false);
    } finally {
      runtime.close();
    }
  });

  it('stores verdicts, raises ai-review warnings with suggestions, saves the reviewer and skips unchanged targets', async () => {
    const { dir, runtime, pipeline } = setup('review');
    try {
      const r = await pipeline.run({ projectDir: dir, gamePath: GAME, provider: 'mock', reviewer: 'reviewer', to: 'validate' });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const total = (await loadSegmentsForTest(dir)).length;
      expect(r.value.review).toEqual({ reviewer: 'reviewer', reviewed: total, flagged: 1 });
      // Aviso, não erro: o apply continua liberado.
      expect(r.value.validation).toMatchObject({ errors: 0 });
      const validation = JSON.parse(await readFile(join(dir, '.babelforge', 'validation.json'), 'utf8'));
      expect(validation.issues).toContainEqual(
        expect.objectContaining({ rule: 'ai-review', severity: 'warning', segmentId: FIX, suggestion: expect.stringContaining('(revisado)') }),
      );
      const manifest = JSON.parse(await readFile(join(dir, 'babelforge.project.json'), 'utf8'));
      expect(manifest.translation.reviewer).toBe('reviewer');

      // Rodar de novo não reenvia nada: o alvo não mudou.
      const again = await pipeline.run({ projectDir: dir, from: 'review', to: 'review' });
      expect(again.ok && again.value.review).toEqual({ reviewer: 'reviewer', reviewed: 0, flagged: 0 });
    } finally {
      runtime.close();
    }
  });

  it('bisects a batch on a bad reply and fails on an unavailable reviewer', async () => {
    const base = createMockProvider();
    let calls = 0;
    const flaky: TranslationProvider = {
      ...base,
      review: async (req, signal) => {
        calls++;
        if (req.items.length > 10) return { ok: false, error: { code: 'PROVIDER_BAD_RESPONSE', message: 'id faltando' } };
        return base.review!(req, signal);
      },
    };
    const down: TranslationProvider = { ...base, review: async () => ({ ok: false, error: { code: 'PROVIDER_UNAVAILABLE', message: 'off' } }) };
    const { dir, runtime, pipeline } = setup('bisect', { flaky, down });
    try {
      const r = await pipeline.run({ projectDir: dir, gamePath: GAME, provider: 'mock', reviewer: 'flaky', to: 'review' });
      expect(r.ok && r.value.review?.reviewed).toBe((await loadSegmentsForTest(dir)).length);
      expect(calls).toBeGreaterThan(4);
      const bad = await pipeline.run({ projectDir: dir, from: 'translate', to: 'review', reviewer: 'down' });
      expect(bad).toMatchObject({ ok: false, error: { code: 'PROVIDER_UNAVAILABLE' } });
    } finally {
      runtime.close();
    }
  });
});

describe('glossary (T-052)', () => {
  it('suggests from deterministic candidates, accepts on request, and the rule then checks targets', async () => {
    const { dir, runtime, pipeline } = setup('glossary');
    try {
      expect((await pipeline.run({ projectDir: dir, gamePath: GAME, provider: 'mock', to: 'extract' })).ok).toBe(true);
      runtime.meter!.setLimit(dir, 1);
      expect(await pipeline.glossary.suggest(dir, 'mock')).toMatchObject({ ok: false, error: { code: 'BUDGET_EXCEEDED' } });
      runtime.meter!.setLimit(dir, null);
      const s = await pipeline.glossary.suggest(dir, 'mock');
      expect(s.ok).toBe(true);
      if (!s.ok) return;
      const terms = s.value.suggestions.map((e) => e.term);
      expect(terms).toEqual(expect.arrayContaining(['Velmora', 'Doran', 'writ']));
      // Nada entra sem aceite.
      expect((await pipeline.glossary.list(dir)).ok && JSON.parse(await readFile(join(dir, 'glossary.json'), 'utf8'))).toEqual([]);

      const a = await pipeline.glossary.accept(dir, ['writ', 'Velmora']);
      expect(a.ok && a.value.added.map((e) => e.term).sort()).toEqual(['Velmora', 'writ']);
      const list = await pipeline.glossary.list(dir);
      expect(list.ok && list.value.glossary).toHaveLength(2);
      expect(list.ok && list.value.suggestions.some((e) => e.term === 'writ')).toBe(false);

      // O mock traduz "[pt-BR] fonte": a regra pede "[pt-BR] writ" onde a fonte tem "writ".
      const r = await pipeline.run({ projectDir: dir, from: 'translate', to: 'validate' });
      expect(r.ok).toBe(true);
      const validation = JSON.parse(await readFile(join(dir, '.babelforge', 'validation.json'), 'utf8'));
      expect(validation.issues.filter((i: { rule: string }) => i.rule === 'glossary').length).toBeGreaterThan(0);
      expect(validation.issues.every((i: { severity: string }) => i.severity === 'warning')).toBe(true);

      expect(await pipeline.glossary.save(dir, [{ term: 'a', caseSensitive: false, kind: 'other' }, { term: 'A', caseSensitive: false, kind: 'other' }])).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    } finally {
      runtime.close();
    }
  });
});

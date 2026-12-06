import { TranslationResponseSchema, type TranslationRequest } from '@babelforge/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockProvider } from '../src/index.js';

const req: TranslationRequest = {
  batchId: 'b1',
  sourceLang: 'en',
  targetLang: 'pt-BR',
  segments: [
    { id: 's1', source: 'Hello {name}, you have %d coins', context: { file: 'dialog.json' }, protectedTokens: ['{name}', '%d'] },
    { id: 's2', source: 'Line one\nLine two', context: { file: 'dialog.json' }, protectedTokens: [] },
    { id: 's3', source: '<b>Bold</b> text', context: { file: 'dialog.json' }, protectedTokens: ['<b>', '</b>'] },
  ],
  glossary: [],
  characters: [],
};

afterEach(() => {
  vi.useRealTimers();
});

describe('mock provider: identity', () => {
  it('declares itself as a local mock', () => {
    const p = createMockProvider();
    expect(p.info).toMatchObject({ id: 'mock', kind: 'mock', local: true });
  });

  it('health check is ok and reports the mock model', async () => {
    const res = await createMockProvider().healthCheck();
    expect(res).toEqual({ ok: true, value: { latencyMs: 0, model: 'mock-1' } });
  });
});

describe('mock provider: deterministic translation', () => {
  it('prefixes each source with the default pt-BR tag and preserves tokens intact', async () => {
    const res = await createMockProvider().translate(req);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(TranslationResponseSchema.parse(res.value)).toBeTruthy();
    expect(res.value.batchId).toBe('b1');
    expect(res.value.model).toBe('mock-1');
    expect(res.value.items).toEqual([
      { id: 's1', target: '[pt-BR] Hello {name}, you have %d coins' },
      { id: 's2', target: '[pt-BR] Line one\nLine two' },
      { id: 's3', target: '[pt-BR] <b>Bold</b> text' },
    ]);
  });

  it('uses a custom prefix when given', async () => {
    const res = await createMockProvider({ prefix: '>> ' }).translate(req);
    expect(res.ok && res.value.items[0]?.target).toBe('>> Hello {name}, you have %d coins');
  });

  it('is deterministic across calls', async () => {
    const p = createMockProvider();
    const a = await p.translate(req);
    const b = await p.translate(req);
    expect(a).toEqual(b);
  });

  it('reports usage with ceil(chars / 4) estimates', async () => {
    const p = createMockProvider();
    const sourceChars = 'Hello {name}, you have %d coins'.length + 'Line one\nLine two'.length + '<b>Bold</b> text'.length;
    expect(p.estimateTokens(req)).toBe(Math.ceil(sourceChars / 4));
    expect(p.estimateTokens({ ...req, segments: [] })).toBe(0);

    const res = await p.translate(req);
    expect(res.ok && res.value.usage).toEqual({
      inputTokens: Math.ceil(sourceChars / 4),
      outputTokens: Math.ceil((sourceChars + 3 * '[pt-BR] '.length) / 4),
    });
  });

  it('returns an empty item list for an empty batch', async () => {
    const res = await createMockProvider().translate({ ...req, segments: [] });
    expect(res.ok && res.value.items).toEqual([]);
  });
});

describe('mock provider: tamper mode', () => {
  it('removes only the first protected token of the targeted segment', async () => {
    const res = await createMockProvider({ tamper: { removeTokenFromId: 's1' } }).translate(req);
    expect(res.ok && res.value.items).toEqual([
      { id: 's1', target: '[pt-BR] Hello , you have %d coins' },
      { id: 's2', target: '[pt-BR] Line one\nLine two' },
      { id: 's3', target: '[pt-BR] <b>Bold</b> text' },
    ]);
  });

  it('leaves segments without protected tokens untouched', async () => {
    const res = await createMockProvider({ tamper: { removeTokenFromId: 's2' } }).translate(req);
    expect(res.ok && res.value.items[1]?.target).toBe('[pt-BR] Line one\nLine two');
  });

  it('does nothing when the id does not exist', async () => {
    const plain = await createMockProvider().translate(req);
    const tampered = await createMockProvider({ tamper: { removeTokenFromId: 'nope' } }).translate(req);
    expect(tampered).toEqual(plain);
  });
});

describe('mock provider: failOnBatch', () => {
  it('fails only the Nth call with PROVIDER_UNAVAILABLE, counting from 1', async () => {
    const p = createMockProvider({ failOnBatch: 2 });

    const first = await p.translate(req);
    const second = await p.translate(req);
    const third = await p.translate(req);

    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: false, error: { code: 'PROVIDER_UNAVAILABLE' } });
    expect(third.ok).toBe(true);
  });

  it('fails the first call when failOnBatch is 1', async () => {
    const res = await createMockProvider({ failOnBatch: 1 }).translate(req);
    expect(res).toMatchObject({ ok: false, error: { code: 'PROVIDER_UNAVAILABLE' } });
  });

  it('never fails when failOnBatch is not set', async () => {
    const p = createMockProvider();
    for (let i = 0; i < 5; i += 1) expect((await p.translate(req)).ok).toBe(true);
  });
});

describe('mock provider: latency and cancellation', () => {
  it('waits for latencyMs before answering', async () => {
    vi.useFakeTimers();
    const p = createMockProvider({ latencyMs: 500 });
    let done = false;
    const pending = p.translate(req).then((r) => {
      done = true;
      return r;
    });

    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).ok).toBe(true);
  });

  it('returns CANCELLED when the signal aborts during latency', async () => {
    const controller = new AbortController();
    const p = createMockProvider({ latencyMs: 10_000 });
    const pending = p.translate(req, controller.signal);
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
  });

  it('returns CANCELLED when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await createMockProvider().translate(req, controller.signal)).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED' },
    });
  });
});

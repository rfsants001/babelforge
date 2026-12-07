import { describe, expect, it } from 'vitest';
import { aiReviewRule, containsTerm, glossaryRule, validateSegments } from '../src/index.js';
import { ctx, seg } from './helpers.js';

const glossary = ctx({
  glossary: [
    { term: 'writ', translation: 'salvo-conduto', caseSensitive: false, kind: 'item' },
    { term: 'Ysolde', caseSensitive: true, kind: 'name' },
  ],
});

describe('glossary rule', () => {
  it('matches whole words only', () => {
    expect(containsTerm('A sealed writ.', 'writ', false)).toBe(true);
    expect(containsTerm('He writes.', 'writ', false)).toBe(false);
    expect(containsTerm('Um Salvo-Conduto', 'salvo-conduto', false)).toBe(true);
  });

  it('warns when the fixed translation is missing', () => {
    const issues = glossaryRule.check(seg('Nobody enters without a writ.', 'Ninguém entra sem uma autorização.'), glossary);
    expect(issues).toEqual([expect.objectContaining({ rule: 'glossary', severity: 'warning', message: expect.stringContaining('salvo-conduto') })]);
    expect(glossaryRule.check(seg('Nobody enters without a writ.', 'Ninguém entra sem um salvo-conduto.'), glossary)).toEqual([]);
  });

  it('warns when a do-not-translate term was changed', () => {
    expect(glossaryRule.check(seg('Lady Ysolde waits.', 'A senhora Isolda espera.'), glossary)).toHaveLength(1);
    expect(glossaryRule.check(seg('Lady Ysolde waits.', 'Lady Ysolde espera.'), glossary)).toEqual([]);
  });

  it('a longer term covers the shorter one inside it (longest match first)', () => {
    const g = ctx({
      glossary: [
        { term: 'Hero', translation: 'herói', caseSensitive: false, kind: 'other' },
        { term: 'Hero of Ashford', caseSensitive: true, kind: 'name' },
      ],
    });
    expect(glossaryRule.check(seg('Open for the <b>Hero of Ashford</b>.', 'Abra para o <b>Hero of Ashford</b>.'), g)).toEqual([]);
    // fora do termo maior, o menor continua valendo
    expect(glossaryRule.check(seg('The Hero of Ashford is no hero.', 'O Hero of Ashford não é nada.'), g)).toHaveLength(1);
  });

  it('never blocks apply', () => {
    const issues = validateSegments([seg('a writ', 'um mandado')], glossary);
    expect(issues.every((i) => i.severity === 'warning')).toBe(true);
  });
});

describe('ai-review rule', () => {
  const review = { by: 'codex', verdict: 'fix' as const, target: 'Não forasteiros.', suggestion: 'Nada de forasteiros.', comment: 'truncado', at: '2026-12-07T00:00:00Z' };

  it('carries the suggestion while the reviewed target is unchanged', () => {
    const s = seg('Not strangers.', 'Não forasteiros.', { aiReview: review });
    expect(aiReviewRule.appliesTo(s, ctx())).toBe(true);
    expect(aiReviewRule.check(s, ctx())).toEqual([
      { rule: 'ai-review', severity: 'warning', segmentId: s.id, message: 'revisão por IA (codex): truncado', suggestion: 'Nada de forasteiros.' },
    ]);
  });

  it('goes stale when the target changes or the verdict is ok', () => {
    expect(aiReviewRule.appliesTo(seg('Not strangers.', 'Nada de forasteiros.', { aiReview: review }), ctx())).toBe(false);
    expect(aiReviewRule.appliesTo(seg('x', 'y', { aiReview: { ...review, verdict: 'ok', target: 'y' } }), ctx())).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { defaultRules, hasBlockingIssues, validateSegments } from '../src/index.js';
import { ctx, seg } from './helpers.js';

describe('validateSegments', () => {
  it('ignora segmentos sem alvo (untranslated e vazios)', () => {
    const issues = validateSegments([seg('Olá {x}', '', { status: 'untranslated' })], ctx());
    expect(issues).toEqual([]);
  });

  it('valida segmento com status draft e alvo vazio', () => {
    const issues = validateSegments([seg('Olá', '', { status: 'draft' })], ctx());
    expect(issues.map((i) => i.rule)).toEqual(['empty-target']);
  });

  it('agrega issues de todas as regras padrão', () => {
    const segments = [
      seg('Hi {name}', 'Oi'),
      seg('Start', 'Start'),
      seg('ok', 'ok ő', { status: 'reviewed' }),
    ];
    const c = ctx({ targetEncoding: 'windows-1252' });
    const issues = validateSegments(segments, c);
    expect(issues.map((i) => i.rule)).toEqual(['protected-tokens', 'untranslated-copy', 'encoding']);
    expect(issues.find((i) => i.rule === 'untranslated-copy')?.severity).toBe('warning');
  });

  it('aceita um conjunto de regras customizado', () => {
    const only = defaultRules.filter((r) => r.id === 'line-breaks');
    expect(validateSegments([seg('a\nb', 'x')], ctx(), only).map((i) => i.rule)).toEqual(['line-breaks']);
  });

  it('não muta os segmentos', () => {
    const s = seg('Hi {name}', 'Oi');
    const before = JSON.stringify(s);
    validateSegments([s], ctx());
    expect(JSON.stringify(s)).toBe(before);
  });
});

describe('hasBlockingIssues', () => {
  it('é true só com severidade error', () => {
    expect(hasBlockingIssues([])).toBe(false);
    expect(hasBlockingIssues([{ rule: 'untranslated-copy', severity: 'warning', message: 'w', segmentId: 'a' }])).toBe(false);
    expect(hasBlockingIssues([{ rule: 'line-breaks', severity: 'error', message: 'e', segmentId: 'a' }])).toBe(true);
  });
});

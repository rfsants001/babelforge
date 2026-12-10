import { describe, expect, it } from 'vitest';
import {
  emptyTargetRule,
  encodingRule,
  lineBreaksRule,
  protectedTokensRule,
  untranslatedCopyRule,
} from '../src/index.js';
import { ctx, seg } from './helpers.js';

describe('protected-tokens', () => {
  it('passa quando os tokens batem (ordem pode mudar)', () => {
    expect(protectedTokensRule.check(seg('Hi {name}, %d coins', 'Oi %d moedas, {name}'), ctx())).toEqual([]);
  });

  it('falha citando faltantes e extras', () => {
    const [issue] = protectedTokensRule.check(seg('Hi {name}', 'Oi {nome}'), ctx());
    expect(issue).toMatchObject({ rule: 'protected-tokens', severity: 'error', segmentId: 'file:key-1' });
    expect(issue?.message).toContain('"{name}"');
    expect(issue?.message).toContain('"{nome}"');
  });
});

describe('empty-target', () => {
  it('passa com alvo preenchido', () => {
    expect(emptyTargetRule.check(seg('Olá', 'Hello'), ctx())).toEqual([]);
  });

  it('falha com alvo vazio ou só espaços quando a fonte tem texto', () => {
    expect(emptyTargetRule.check(seg('Olá', ''), ctx())[0]?.severity).toBe('error');
    expect(emptyTargetRule.check(seg('Olá', '   '), ctx())[0]?.rule).toBe('empty-target');
  });

  it('não falha quando a fonte também é vazia', () => {
    expect(emptyTargetRule.check(seg('  ', ''), ctx())).toEqual([]);
  });
});

describe('untranslated-copy', () => {
  it('avisa quando o alvo é cópia idêntica de texto com letras', () => {
    const [issue] = untranslatedCopyRule.check(seg('Start', 'Start'), ctx());
    expect(issue).toMatchObject({ rule: 'untranslated-copy', severity: 'warning' });
  });

  it('passa quando o alvo foi traduzido', () => {
    expect(untranslatedCopyRule.check(seg('Start', 'Iniciar'), ctx())).toEqual([]);
  });

  it('não se aplica a strings só com números, símbolos ou tokens', () => {
    const numeric = seg('123 ★ {0}', '123 ★ {0}');
    expect(untranslatedCopyRule.appliesTo(numeric, ctx())).toBe(false);
    expect(untranslatedCopyRule.appliesTo(seg('Start', 'Start'), ctx())).toBe(true);
  });
});

describe('line-breaks', () => {
  it('passa com o mesmo número de quebras reais (CRLF conta como uma)', () => {
    expect(lineBreaksRule.check(seg('a\r\nb', 'x\ny'), ctx())).toEqual([]);
  });

  it('falha quando o número de quebras difere', () => {
    const [issue] = lineBreaksRule.check(seg('a\nb\nc', 'x y z'), ctx());
    expect(issue).toMatchObject({ rule: 'line-breaks', severity: 'error' });
    expect(issue?.message).toContain('fonte tem 2, alvo tem 0');
  });

  it('ignora \\n escapado como texto', () => {
    expect(lineBreaksRule.check(seg('a\\nb', 'x y'), ctx())).toEqual([]);
  });
});

describe('encoding', () => {
  it('aceita texto Unicode válido em UTF-8 e ignora arquivos sem codificação declarada', () => {
    expect(encodingRule.check(seg('a', 'ő 🎮'), ctx())).toEqual([]);
    expect(encodingRule.appliesTo(seg('a', 'ő'), ctx({ targetEncoding: undefined }))).toBe(false);
  });

  it('uses the file encoding before the adapter default and checks its prepared output', () => {
    const original = seg('An action.', 'Ac\u0327a\u0303o.');
    const cp1252 = ctx({ targetEncoding: 'windows-1252', prepareExportTarget: (segment) => segment.target.normalize('NFC') });
    expect(encodingRule.check(original, cp1252)).toEqual([]);
    const utf8File = { ...original, target: '日本語 🎮', context: { ...original.context, targetEncoding: 'utf-8' as const } };
    expect(encodingRule.check(utf8File, cp1252)).toEqual([]);
    expect(encodingRule.check({ ...utf8File, target: '\uD800' }, cp1252)[0]).toMatchObject({
      rule: 'encoding', severity: 'error', segmentId: original.id, message: expect.stringContaining('U+D800'),
    });
    expect(encodingRule.check({ ...original, target: 'Ação 🎮.' }, cp1252)[0]).toMatchObject({
      rule: 'encoding', severity: 'error', segmentId: original.id, message: expect.stringContaining('U+1F3AE'),
    });
    expect(original.target).toBe('Ac\u0327a\u0303o.');
  });

  it('windows-1252 aceita acentos latinos e os mapeamentos 0x80..0x9F', () => {
    const c = ctx({ targetEncoding: 'windows-1252' });
    expect(encodingRule.check(seg('a', 'çãé € “aspas” …'), c)).toEqual([]);
  });

  it('windows-1252 rejeita ő e caracteres fora da tabela, sem repetir', () => {
    const c = ctx({ targetEncoding: 'windows-1252' });
    const [issue] = encodingRule.check(seg('a', 'ő ő 漢'), c);
    expect(issue).toMatchObject({ rule: 'encoding', severity: 'error' });
    expect(issue?.message).toContain('U+0151');
    expect(issue?.message).toContain('U+6F22');
    expect(issue?.message.match(/U\+0151/g)).toHaveLength(1);
  });

  it('latin1 é ISO-8859-1 estrito: rejeita o símbolo do euro', () => {
    const c = ctx({ targetEncoding: 'latin1' });
    expect(encodingRule.check(seg('a', 'café'), c)).toEqual([]);
    expect(encodingRule.check(seg('a', '€'), c)[0]?.rule).toBe('encoding');
  });

  it('encoding desconhecido não é checado', () => {
    expect(encodingRule.appliesTo(seg('a', 'ő'), ctx({ targetEncoding: 'shift_jis' }))).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { findViolations, isLicenseAllowed } from './license-check.mjs';

describe('isLicenseAllowed', () => {
  it('aceita licenças permissivas da allowlist', () => {
    expect(isLicenseAllowed('MIT')).toBe(true);
    expect(isLicenseAllowed('BSD-3-Clause')).toBe(true);
  });

  it('aceita "A OR B" se alguma opção estiver na allowlist', () => {
    expect(isLicenseAllowed('(MIT OR GPL-3.0)')).toBe(true);
    expect(isLicenseAllowed('GPL-3.0 OR Apache-2.0')).toBe(true);
  });

  it('rejeita "A AND B" se qualquer parte estiver fora', () => {
    expect(isLicenseAllowed('MIT AND GPL-3.0')).toBe(false);
  });

  it('rejeita GPL-3.0 e licenças vazias ou desconhecidas', () => {
    expect(isLicenseAllowed('GPL-3.0')).toBe(false);
    expect(isLicenseAllowed('UNLICENSED')).toBe(false);
    expect(isLicenseAllowed('')).toBe(false);
  });
});

describe('findViolations', () => {
  it('falha quando há um pacote GPL-3.0', () => {
    const report = {
      MIT: [{ name: 'ok-lib', versions: ['1.0.0'] }],
      'GPL-3.0': [{ name: 'bad-lib', versions: ['2.1.0'] }],
    };
    const violations = findViolations(report);
    expect(violations).toEqual([{ name: 'bad-lib', versions: ['2.1.0'], license: 'GPL-3.0' }]);
  });

  it('ignora apenas exceções explícitas (name + licença)', () => {
    const report = {
      'MPL-2.0': [
        { name: 'lightningcss', versions: ['1.33.0'] },
        { name: 'lightningcss-linux-x64-gnu', versions: ['1.33.0'] },
        { name: 'other', versions: ['1.0.0'] },
      ],
    };
    const violations = findViolations(report);
    expect(violations.map((v) => v.name)).toEqual(['other']);
  });

  it('passa com lista limpa', () => {
    const report = {
      MIT: [{ name: 'a', versions: ['1.0.0'] }],
      'Apache-2.0': [{ name: 'b', versions: ['3.0.0'] }],
      'Python-2.0': [{ name: 'tool', versions: ['0.1.0'] }],
    };
    expect(findViolations(report)).toEqual([]);
  });
});

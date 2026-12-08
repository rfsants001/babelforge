import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// fileURLToPath: no Windows, URL.pathname vira "/D:/..." (caminho inválido).
const root = fileURLToPath(new URL('..', import.meta.url));
const eslint = new ESLint({ cwd: root, ignore: false });

async function messages(file) {
  const [result] = await eslint.lintFiles([file]);
  return result.messages;
}

describe('fronteiras de pacotes (ESLint)', () => {
  it('adapter importando @babelforge/core falha', async () => {
    const msgs = await messages('scripts/lint-fixtures/adapters/fake/src/bad.ts');
    expect(msgs.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
  });
  it('adapter importando contracts/adapter-kit/node:/libs passa', async () => {
    expect(await messages('scripts/lint-fixtures/adapters/fake/src/good.ts')).toEqual([]);
  });
  it('contracts importando @babelforge/* falha', async () => {
    const msgs = await messages('scripts/lint-fixtures/packages/contracts/src/bad.ts');
    expect(msgs.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
  });
  it('core importando adapter concreto falha; adapter-kit/contracts passa', async () => {
    const bad = await messages('scripts/lint-fixtures/packages/core/src/bad.ts');
    expect(bad.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
    expect(await messages('scripts/lint-fixtures/packages/core/src/good.ts')).toEqual([]);
  });
});

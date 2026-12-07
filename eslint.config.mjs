import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Regras de dependencia (ARCHITECTURE.md §3). Globs com `**/` para valer tambem
// nas fixtures de scripts/lint-fixtures/.
const BF = '@babelforge/*';

const adapterProviderRule = {
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        {
          // Só contracts e os kits entre os pacotes do workspace.
          group: [BF, '!@babelforge/contracts', '!@babelforge/adapter-kit', '!@babelforge/provider-kit'],
          message: 'adapters/providers só podem importar @babelforge/contracts, @babelforge/adapter-kit e @babelforge/provider-kit.',
        },
        {
          group: ['**/packages/*', '**/apps/*', '**/adapters/*', '**/providers/*'],
          message: 'Import relativo entre pacotes proibido; use o nome do pacote permitido.',
        },
      ],
    },
  ],
};

const contractsRule = {
  'no-restricted-imports': [
    'error',
    { patterns: [{ group: [BF], message: 'packages/contracts não pode importar nenhum @babelforge/*.' }] },
  ],
};

const coreRule = {
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        {
          group: ['@babelforge/adapter-*', '@babelforge/provider-*', '!@babelforge/adapter-kit'],
          message: 'core não importa adapter/provider concreto; use registries.',
        },
        {
          group: ['**/adapters/*', '**/providers/*'],
          message: 'core não importa adapter/provider concreto; use registries.',
        },
      ],
    },
  ],
};

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/coverage/**',
      '**/target/**',
      '.claude/**',
      // Fixtures violam regras de propósito; só o teste as lintará (ignore: false).
      'scripts/lint-fixtures/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { languageOptions: { globals: globals.node } },
  {
    // Regex com caracteres de controle é intencional (validação de nomes de arquivo).
    files: ['packages/contracts/src/patch.ts'],
    rules: { 'no-control-regex': 'off' },
  },
  {
    files: ['**/test/**/*.ts', '**/*.test.{ts,mts,mjs}'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    files: ['adapters/**/*.{ts,tsx,js,mjs}', 'providers/**/*.{ts,tsx,js,mjs}', '**/lint-fixtures/**/adapters/**/*.ts'],
    rules: adapterProviderRule,
  },
  {
    files: ['packages/contracts/**/*.{ts,tsx,js,mjs}', '**/lint-fixtures/**/packages/contracts/**/*.ts'],
    rules: contractsRule,
  },
  {
    files: ['packages/core/**/*.{ts,tsx,js,mjs}', '**/lint-fixtures/**/packages/core/**/*.ts'],
    rules: coreRule,
  },
);

#!/usr/bin/env node
// Checagem de licenças das dependências (produção + dev) contra a allowlist.
// Fonte: docs/research/LICENSE_AUDIT.md §4.
//
// Allowlist (SPDX):
//   MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Zlib, 0BSD, Unicode-3.0,
//   BlueOak-1.0.0, CC0-1.0 (código/dados permissivos)
//   Python-2.0 (apenas pacotes de tooling de build/teste)
//
// Expressões "A OR B" passam se alguma opção estiver na allowlist.
// Expressões "A AND B" passam só se todas estiverem na allowlist.
// Qualquer outra licença (GPL, LGPL, AGPL, SSPL, UNLICENSED, UNKNOWN...) falha.
//
// Exceções explícitas (LICENSE_AUDIT §4.1: MPL-2.0 só caso a caso, arquivo inalterado):
//   - lightningcss@* (MPL-2.0): dev-only, transitiva de vitest -> vite. Não entra no
//     produto e não é modificada. Qualquer nova exceção exige entrada aqui + revisão.
//
// Uso: node scripts/license-check.mjs   (ou pnpm license:check)

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ALLOWLIST = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Zlib',
  '0BSD',
  'Unicode-3.0',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Python-2.0',
]);

/** Verifica uma única expressão de licença. Retorna true se permitida. */
export function isLicenseAllowed(expression, allowlist = ALLOWLIST) {
  const expr = String(expression ?? '').trim();
  if (!expr) return false;
  const stripped = expr.replace(/[()]/g, ' ').trim();
  const orParts = stripped.split(/\s+OR\s+/);
  return orParts.some((orPart) => {
    const andParts = orPart.split(/\s+AND\s+/).map((p) => p.trim()).filter(Boolean);
    return andParts.length > 0 && andParts.every((id) => allowlist.has(id));
  });
}

export const EXCEPTIONS = [
  { name: 'lightningcss', license: 'MPL-2.0', reason: 'dev-only via vitest->vite, LICENSE_AUDIT §4.1' },
];

/**
 * Função pura. Recebe o JSON de `pnpm licenses list --json`
 * (objeto { "<licença>": [ { name, versions, ... } ] }) e devolve as violações.
 */
export function findViolations(report, allowlist = ALLOWLIST, exceptions = EXCEPTIONS) {
  const violations = [];
  for (const [license, packages] of Object.entries(report ?? {})) {
    if (isLicenseAllowed(license, allowlist)) continue;
    for (const pkg of packages ?? []) {
      // Casa o nome exato e os binários por plataforma (ex.: lightningcss-linux-x64-gnu).
      const excepted = exceptions.some(
        (e) => e.license === license && (pkg.name === e.name || pkg.name.startsWith(`${e.name}-`)),
      );
      if (excepted) continue;
      violations.push({
        name: pkg.name,
        versions: pkg.versions ?? [],
        license,
      });
    }
  }
  return violations;
}

function main() {
  let raw;
  try {
    raw = execFileSync('pnpm', ['licenses', 'list', '--json'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    console.error('license-check: falha ao executar `pnpm licenses list --json`');
    console.error(err.message);
    process.exit(2);
  }
  const report = raw.trim() ? JSON.parse(raw) : {};
  const violations = findViolations(report);
  if (violations.length === 0) {
    const total = Object.values(report).reduce((n, list) => n + list.length, 0);
    console.log(`license-check: OK (${total} pacotes dentro da allowlist)`);
    return;
  }
  console.error(`license-check: ${violations.length} violação(ões) fora da allowlist:`);
  for (const v of violations) {
    console.error(`  - ${v.name}@${v.versions.join(',')} -> ${v.license}`);
  }
  process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}

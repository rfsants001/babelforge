#!/usr/bin/env node
// Revisão cruzada de traduções: cada projeto é revisado pelo provider do OUTRO projeto.
// Uso: node apps/cli/scripts/translation-qa.mjs <projA> <providerA> <projB> <providerB> <saida-dir> [--batch 25]
// Ex.: projA traduzido com claude-code é revisado pelo codex, e vice-versa. Gera qa.json e qa.md.
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createProviderFactory } from '@babelforge/runtime';

const [projA, provA, projB, provB, outDir, ...rest] = process.argv.slice(2);
if (!outDir) {
  console.error('uso: translation-qa.mjs <projA> <providerA> <projB> <providerB> <saida-dir> [--batch N]');
  process.exit(2);
}
const batchSize = Number(rest[rest.indexOf('--batch') + 1]) || 25;
const providers = createProviderFactory({});

async function loadProject(dir) {
  const manifest = JSON.parse(await readFile(join(dir, 'babelforge.project.json'), 'utf8'));
  const glossary = JSON.parse(await readFile(join(dir, 'glossary.json'), 'utf8').catch(() => '[]'));
  const segments = [];
  for (const f of (await readdir(join(dir, 'translations'))).filter((n) => n.endsWith('.jsonl')).sort()) {
    for (const line of (await readFile(join(dir, 'translations', f), 'utf8')).split('\n')) {
      if (line.trim()) segments.push({ ...JSON.parse(line), file: f });
    }
  }
  return { manifest, glossary: Array.isArray(glossary) ? glossary : glossary.entries ?? [], segments };
}

async function review(project, reviewerId) {
  const reviewer = providers(reviewerId);
  if (!reviewer?.review) throw new Error(`provider sem review: ${reviewerId}`);
  const { languages } = project.manifest;
  const verdicts = [];
  const todo = project.segments.filter((s) => s.target);
  for (let i = 0; i < todo.length; i += batchSize) {
    const slice = todo.slice(i, i + batchSize);
    const req = {
      batchId: `qa-${reviewerId}-${i}`,
      sourceLang: languages.source,
      targetLang: languages.target,
      items: slice.map((s) => ({ id: s.id, source: s.source, target: s.target, context: s.context ?? {} })),
      glossary: project.glossary,
    };
    const started = Date.now();
    const res = await reviewer.review(req);
    if (!res.ok) throw new Error(`${reviewerId} lote ${i}: ${res.error.code} ${res.error.message}`);
    console.error(`[${reviewerId}] revisou ${i + slice.length}/${todo.length} em ${((Date.now() - started) / 1000).toFixed(0)} s`);
    verdicts.push(...res.value.items);
  }
  return verdicts;
}

function summarize(project, translator, reviewer, verdicts) {
  const byId = new Map(project.segments.map((s) => [s.id, s]));
  const fixes = verdicts.filter((v) => v.verdict === 'fix').map((v) => ({ ...v, source: byId.get(v.id)?.source, target: byId.get(v.id)?.target }));
  const statuses = {};
  let issues = 0;
  for (const s of project.segments) {
    statuses[s.status] = (statuses[s.status] ?? 0) + 1;
    issues += s.issues?.length ?? 0;
  }
  return { translator, reviewer, total: project.segments.length, statuses, validationIssues: issues, reviewed: verdicts.length, fixes };
}

const [a, b] = await Promise.all([loadProject(resolve(projA)), loadProject(resolve(projB))]);
const [revA, revB] = await Promise.all([review(a, provB), review(b, provA)]);
const report = [summarize(a, provA, provB, revA), summarize(b, provB, provA, revB)];

// Onde os dois tradutores divergem: útil para ler as escolhas lado a lado.
const bById = new Map(b.segments.map((s) => [s.id, s]));
const differ = a.segments.filter((s) => bById.get(s.id) && bById.get(s.id).target !== s.target).length;

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'qa.json'), JSON.stringify({ report, differ }, null, 2));
const md = [`# QA de tradução: revisão cruzada`, ''];
for (const r of report) {
  md.push(`## ${r.translator} (revisado por ${r.reviewer})`, '');
  md.push(`- Segmentos: ${r.total} · status: ${Object.entries(r.statuses).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  md.push(`- Problemas das regras de validação: ${r.validationIssues}`);
  md.push(`- Revisados: ${r.reviewed} · marcados para corrigir: **${r.fixes.length}** (${((1 - r.fixes.length / Math.max(r.reviewed, 1)) * 100).toFixed(1)}% aprovados)`, '');
  for (const f of r.fixes) {
    md.push(`### \`${f.id}\``, `- Original: ${f.source}`, `- Tradução: ${f.target}`, `- Sugestão: ${f.suggestion ?? '—'}`, `- Motivo: ${f.comment ?? '—'}`, '');
  }
}
md.push(`Segmentos em que os dois tradutores escolheram textos diferentes: ${differ} de ${a.segments.length}.`);
await writeFile(join(outDir, 'qa.md'), md.join('\n') + '\n');
console.log(md.join('\n'));

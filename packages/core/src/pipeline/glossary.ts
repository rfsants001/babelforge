import { z } from 'zod';
import { GlossaryEntrySchema, type GlossaryEntry, type Segment } from '@babelforge/contracts';
import { extractProtectedTokens } from '@babelforge/workspace';
import { meteredTask, preflightProvider } from './preflight.js';
import { newUlid } from './ulid.js';
import { failure } from './errors.js';
import { layout, loadSegments, readGlossary, readJson, readManifest, writeJson } from './project-files.js';
import type { PipelineDeps } from './types.js';

/**
 * Glossário (T-052). A IA só PROPÕE: candidatos são extraídos aqui de forma determinística e apenas
 * esses termos, com até 2 linhas de exemplo, vão ao provider (RNF-05). A proposta fica em
 * `.babelforge/glossary-suggestions.json` e só entra no `glossary.json` quando a pessoa aceita.
 */

export const MAX_CANDIDATES = 80;
const SUGGEST_BATCH = 40;
const EXAMPLE_MAX = 200;

const STOPWORDS = new Set(
  ('a an the and or but if then so of to in on at by for with from as is are was were be been it its this that these those ' +
    'i you he she we they me him her us them my your his our their what who why how when where which there here not no yes ' +
    'do does did have has had will would can could should may might must let just only still now one two three each every all some')
    .split(' '),
);

export const SuggestionsFileSchema = z.object({
  provider: z.string(),
  at: z.string(),
  items: z.array(GlossaryEntrySchema),
});
export type SuggestionsFile = z.infer<typeof SuggestionsFileSchema>;

export interface GlossaryCandidate {
  term: string;
  examples: string[];
  count: number;
}

const suggestionsFile = (projectDir: string): string => `${layout(projectDir).meta}/glossary-suggestions.json`;

/** Texto sem tokens protegidos (placeholders, códigos); o conteúdo entre tags é mantido. */
function plain(seg: Segment): string {
  let text = seg.source;
  for (const t of extractProtectedTokens(seg.source, seg.tokenProfile)) text = text.replaceAll(t, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

const isCap = (w: string): boolean => /^\p{Lu}[\p{L}'’-]*$/u.test(w);
const words = (text: string): string[] => text.split(/[^\p{L}\p{N}'’-]+/u).filter(Boolean);

/**
 * Candidatos determinísticos:
 * - nomes: palavra (ou sequência de até 3) com inicial maiúscula fora do início da frase, e falantes (`context.speaker`);
 * - destaques: trechos entre `<b>…</b>`;
 * - termos de interface/itens: palavras de nomes curtos em Title Case (ex.: "Velmora Writ") que reaparecem em outras falas.
 */
export function extractCandidates(segments: readonly Segment[], existing: readonly GlossaryEntry[] = []): GlossaryCandidate[] {
  const known = new Set(existing.map((e) => e.term.toLowerCase()));
  const found = new Map<string, { term: string; count: number; examples: Set<string>; strong: boolean }>();
  const add = (term: string, example: string, strong = false): void => {
    const t = term.trim();
    if (t.length < 2 || STOPWORDS.has(t.toLowerCase()) || known.has(t.toLowerCase()) || /^\p{N}+$/u.test(t)) return;
    const key = t.toLowerCase();
    const hit = found.get(key) ?? { term: t, count: 0, examples: new Set<string>(), strong: false };
    // Visto em minúscula no texto corrido: é substantivo comum ("Writ" no nome do item -> "writ").
    if (t === key) hit.term = t;
    hit.count += 1;
    hit.strong ||= strong;
    if (hit.examples.size < 2) hit.examples.add(example.length > EXAMPLE_MAX ? `${example.slice(0, EXAMPLE_MAX)}…` : example);
    found.set(key, hit);
  };
  const texts = segments.map((s) => ({ seg: s, text: plain(s) }));

  for (const { seg, text } of texts) {
    if (seg.context.speaker) add(seg.context.speaker, text, true);
    for (const m of seg.source.matchAll(/<b>([^<]{2,40})<\/b>/g)) if (m[1]) add(m[1], text, true);
    // Sequências em maiúscula fora do início de frase.
    for (const sentence of text.split(/(?<=[.!?…])\s+/u)) {
      const ws = words(sentence);
      for (let i = 1; i < ws.length; i++) {
        if (!isCap(ws[i] ?? '')) continue;
        let j = i;
        while (j + 1 < ws.length && j - i < 2 && isCap(ws[j + 1] ?? '')) j++;
        add(ws.slice(i, j + 1).join(' '), text, true);
        i = j;
      }
    }
  }
  // Palavras de nomes curtos em Title Case que reaparecem em minúscula no texto corrido (ex.: "Writ" -> "writ").
  for (const { text } of texts) {
    const ws = words(text);
    if (ws.length === 0 || ws.length > 3 || !ws.every(isCap)) continue;
    for (const w of ws) {
      const lw = w.toLowerCase();
      if (lw === w) continue;
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${lw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u');
      const example = texts.find((t) => t.text !== text && re.test(t.text))?.text;
      if (example !== undefined) add(lw, example, false);
    }
  }
  return [...found.values()]
    .filter((c) => c.strong || c.count >= 1)
    .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
    .slice(0, MAX_CANDIDATES)
    .map((c) => ({ term: c.term, examples: [...c.examples], count: c.count }));
}

export async function readSuggestions(projectDir: string): Promise<SuggestionsFile | undefined> {
  const raw = await readJson(suggestionsFile(projectDir));
  return raw === undefined ? undefined : SuggestionsFileSchema.parse(raw);
}

/** Pede ao provider a proposta de glossário e grava em `.babelforge/glossary-suggestions.json`. */
export async function suggestGlossary(
  deps: PipelineDeps,
  projectDir: string,
  providerId: string,
  signal: AbortSignal,
  now: string,
): Promise<{ candidates: number; suggestions: GlossaryEntry[] }> {
  const provider = deps.providerFactory(providerId);
  if (!provider) throw failure('PROVIDER_UNAVAILABLE', `provider desconhecido: ${providerId}`);
  if (!provider.suggestGlossary) throw failure('PROVIDER_UNAVAILABLE', `o provider ${providerId} não sugere glossário`);
  const manifest = await readManifest(projectDir);
  const segments = await loadSegments(projectDir);
  if (segments.length === 0) throw failure('WORKSPACE_MISSING', 'nenhum segmento: rode extract antes', 'bf extract -p <projeto>');
  const candidates = extractCandidates(segments, await readGlossary(projectDir));
  const suggestions: GlossaryEntry[] = [];
  if (candidates.length) {
    await preflightProvider({ deps, projectDir }, segments);
    const jobId = (deps.newId ?? newUlid)();
    const jobs = deps.stores.jobs;
    jobs.create({ id: jobId, projectId: projectDir, kind: 'glossary', state: 'running', startedAt: now });
    try {
      for (let i = 0; i < candidates.length; i += SUGGEST_BATCH) {
        if (signal.aborted) throw failure('CANCELLED', 'sugestão cancelada');
        const request = {
          batchId: `glossary-${i / SUGGEST_BATCH}`,
          sourceLang: manifest.languages.source,
          targetLang: manifest.languages.target,
          candidates: candidates.slice(i, i + SUGGEST_BATCH).map(({ term, examples }) => ({ term, examples })),
          ...(manifest.translation.styleGuide ? { styleGuide: manifest.translation.styleGuide } : {}),
        };
        const res = await meteredTask(deps, jobId, 'glossary', provider,
          Math.ceil(JSON.stringify(request).length / 3) + request.candidates.length * 50, () => provider.suggestGlossary!(request, signal));
        if (!res.ok) throw failure(res.error.code, res.error.message, res.error.hint);
        suggestions.push(...res.value.items);
      }
      jobs.updateState(jobId, 'completed', { progress: 1, finishedAt: (deps.now?.() ?? new Date()).toISOString() });
    } catch (error) {
      jobs.updateState(jobId, 'failed', { finishedAt: (deps.now?.() ?? new Date()).toISOString() });
      throw error;
    }
  }
  await writeJson(suggestionsFile(projectDir), { provider: providerId, at: now, items: suggestions } satisfies SuggestionsFile);
  return { candidates: candidates.length, suggestions };
}

/** Move as sugestões aceitas (todas, ou só `terms`) para o `glossary.json`; termos já existentes não são sobrescritos. */
export async function acceptSuggestions(projectDir: string, terms?: readonly string[]): Promise<{ added: GlossaryEntry[]; remaining: number }> {
  const file = await readSuggestions(projectDir);
  if (!file) throw failure('WORKSPACE_MISSING', 'nenhuma sugestão de glossário', 'bf glossary suggest -p <projeto> --provider <id>');
  const wanted = terms ? new Set(terms.map((t) => t.toLowerCase())) : undefined;
  const glossary = await readGlossary(projectDir);
  const have = new Set(glossary.map((g) => g.term.toLowerCase()));
  const added: GlossaryEntry[] = [];
  const rest: GlossaryEntry[] = [];
  for (const s of file.items) {
    const take = wanted === undefined || wanted.has(s.term.toLowerCase());
    if (take && !have.has(s.term.toLowerCase())) {
      added.push(s);
      have.add(s.term.toLowerCase());
    } else if (!take) rest.push(s);
  }
  await writeJson(layout(projectDir).glossary, [...glossary, ...added]);
  await writeJson(suggestionsFile(projectDir), { ...file, items: rest });
  return { added, remaining: rest.length };
}

/** Substitui o glossário inteiro (editor da UI); valida cada entrada e recusa termos repetidos. */
export async function saveGlossary(projectDir: string, entries: readonly GlossaryEntry[]): Promise<GlossaryEntry[]> {
  const parsed = z.array(GlossaryEntrySchema).parse(entries);
  const seen = new Set<string>();
  for (const e of parsed) {
    const k = e.term.toLowerCase();
    if (seen.has(k)) throw failure('VALIDATION_FAILED', `termo repetido no glossário: ${e.term}`);
    seen.add(k);
  }
  await writeJson(layout(projectDir).glossary, parsed);
  return parsed;
}

import { createHash } from 'node:crypto';
import type { Character, GlossaryEntry, LangTag, Segment, TranslationRequest } from '@babelforge/contracts';

export const DEFAULT_BATCH_SIZE = 40;

/** Everything a request needs besides the segments themselves. */
export interface RequestContext {
  sourceLang: LangTag;
  targetLang: LangTag;
  glossary: GlossaryEntry[];
  characters: Character[];
  styleGuide?: string | undefined;
}

export interface PlanOptions extends RequestContext {
  /** Default 40 (SECURITY T4: only the batch goes to the provider). */
  batchSize?: number;
  /** When set, only these ids are planned (any status except blocked/orphaned is still required to be pending unless listed). */
  ids?: readonly string[];
}

export interface PlannedBatch {
  /** Deterministic: position + hash of the ids, so a changed plan never matches an old checkpoint. */
  batchId: string;
  index: number;
  segments: Segment[];
  request: TranslationRequest;
}

function termOccurs(entry: GlossaryEntry, text: string): boolean {
  return entry.caseSensitive ? text.includes(entry.term) : text.toLowerCase().includes(entry.term.toLowerCase());
}

/** Glossary terms that occur in at least one source of the batch. */
export function filterGlossary(glossary: GlossaryEntry[], segments: readonly Segment[]): GlossaryEntry[] {
  return glossary.filter((g) => segments.some((s) => termOccurs(g, s.source)));
}

/** Characters whose id, name or alias is a speaker in the batch. */
export function filterCharacters(characters: Character[], segments: readonly Segment[]): Character[] {
  const speakers = new Set(
    segments.map((s) => s.context.speaker?.trim().toLowerCase()).filter((s): s is string => Boolean(s)),
  );
  if (speakers.size === 0) return [];
  return characters.filter((c) =>
    [c.id, c.name, ...c.aliases].some((n) => speakers.has(n.trim().toLowerCase())),
  );
}

/** Builds the (already filtered) request for an arbitrary group of segments. */
export function buildRequest(batchId: string, segments: readonly Segment[], ctx: RequestContext): TranslationRequest {
  return {
    batchId,
    sourceLang: ctx.sourceLang,
    targetLang: ctx.targetLang,
    segments: segments.map((s) => ({
      id: s.id,
      source: s.source,
      context: s.context,
      protectedTokens: s.protectedTokens,
    })),
    glossary: filterGlossary(ctx.glossary, segments),
    characters: filterCharacters(ctx.characters, segments),
    ...(ctx.styleGuide ? { styleGuide: ctx.styleGuide } : {}),
  };
}

function batchIdFor(index: number, segments: readonly Segment[]): string {
  const hash = createHash('sha256').update(segments.map((s) => s.id).join('\u0000')).digest('hex').slice(0, 10);
  return `b${String(index + 1).padStart(4, '0')}-${hash}`;
}

/** Splits pending segments (untranslated | stale, or the requested ids) into batches. */
export function planBatches(segments: readonly Segment[], options: PlanOptions): PlannedBatch[] {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError('batchSize deve ser inteiro >= 1');
  const wanted = options.ids ? new Set(options.ids) : undefined;
  const pending = segments.filter((s) =>
    wanted ? wanted.has(s.id) : s.status === 'untranslated' || s.status === 'stale',
  );
  const batches: PlannedBatch[] = [];
  for (let i = 0; i < pending.length; i += batchSize) {
    const chunk = pending.slice(i, i + batchSize);
    const index = batches.length;
    const batchId = batchIdFor(index, chunk);
    batches.push({ batchId, index, segments: chunk, request: buildRequest(batchId, chunk, options) });
  }
  return batches;
}

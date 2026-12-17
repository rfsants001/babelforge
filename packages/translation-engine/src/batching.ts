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
  /** Share one request for repeated lines with the same translation constraints. */
  groupRepeated?: boolean;
  /** Default 40 (SECURITY T4: only the batch goes to the provider). */
  batchSize?: number;
  /** Source and placeholder budget. An oversized segment is isolated for fragment translation. */
  maxBatchChars?: number;
  /** When set, only these ids are planned, regardless of their current status. */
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

/** Splits pending segments (untranslated, stale or blocked) into batches. */
export function planBatches(segments: readonly Segment[], options: PlanOptions, repeated?: Map<string, Segment[]>): PlannedBatch[] {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError('batchSize deve ser inteiro >= 1');
  const wanted = options.ids ? new Set(options.ids) : undefined;
  let pending = segments.filter((s) =>
    wanted ? wanted.has(s.id) : s.status === 'untranslated' || s.status === 'stale' || s.status === 'blocked',
  );
  if (options.groupRepeated) {
    const leaders = new Map<string, string>();
    pending = pending.filter(segment => {
      const { key, ...context } = segment.context;
      // Key includes the physical occurrence. Preserve the field role for short,
      // potentially ambiguous labels, as well as the speaker and encoding.
      const field = key?.split('/').pop()?.split('#')[0];
      const shared = segment.tokenProfile === 'unreal' && /\.int$/i.test(context.file)
        && /^(?:Speaker|ItemName|ItemCategory|ItemDescription|(?:Search|Use|Loot|NotLootable|FailedUse)DisplayString)$/i.test(field ?? '');
      const role = shared || segment.source.length < 20 ? field : undefined;
      const group = shared ? { ...context, file: '', scene: '' } : context;
      const k = JSON.stringify([segment.source, segment.tokenProfile, group, role, segment.protectedTokens]);
      const leader = leaders.get(k);
      if (leader === undefined) {
        leaders.set(k, segment.id);
        return true;
      }
      if (repeated) {
        const other = repeated.get(leader) ?? [];
        other.push(segment);
        repeated.set(leader, other);
      }
      return false;
    });
  }
  const batches: PlannedBatch[] = [];
  const budget = options.maxBatchChars ?? Infinity;
  let chunk: Segment[] = [];
  let chars = 0;
  const flush = () => {
    if (!chunk.length) return;
    const index = batches.length;
    const batchId = batchIdFor(index, chunk);
    batches.push({ batchId, index, segments: chunk, request: buildRequest(batchId, chunk, options) });
    chunk = [];
    chars = 0;
  };
  for (const segment of pending) {
    const size = segment.source.length + segment.protectedTokens.reduce((n, token) => n + token.length, 0) + 100;
    const oversized = segment.source.length > Math.floor(budget / 2);
    if (oversized || chunk.length >= batchSize || chars + size > budget) flush();
    chunk.push(segment);
    chars += size;
    if (oversized) flush();
  }
  flush();
  return batches;
}

import { mkdir } from 'node:fs/promises';
import type { Segment, SegmentCategory, TranslationPlan, ValidationContext, TranslationScope } from '@babelforge/contracts';
import { planBatches } from '@babelforge/translation-engine';
import { validateSegments } from '@babelforge/validation';
import { withAdapterValidation } from './adapter-validation.js';
import { mergeIncremental } from '@babelforge/workspace';
import { failure } from './errors.js';
import { adapterContext } from './inspect.js';
import { layout, loadSegments, readCharacters, readGame, readGlossary, readManifest, saveSegments } from './project-files.js';
import type { PipelineDeps } from './types.js';

const ready = (segment: Segment): boolean => segment.status === 'translated' || segment.status === 'reviewed';

export function segmentCategory(segment: Segment): SegmentCategory {
  const { category, targetEncoding, file, speaker } = segment.context;
  if (category) return category;
  if (targetEncoding === 'utf-16le' && /(?:^|\/)interface\//i.test(file)) return 'menu';
  if (/(?:^|[/_.-])(?:menu|interface|ui)(?:[/_.-]|$)/i.test(file)) return 'menu';
  if (speaker || /(?:^|[/_.-])(?:dialogue|dialog)(?:[/_.-]|$)/i.test(file)) return 'dialogue';
  return 'other';
}

export function pendingSelection(segments: readonly Segment[], scope?: TranslationScope): Segment[] {
  const pending = segments.filter((segment) =>
    (segment.status === 'untranslated' || segment.status === 'stale' || segment.status === 'blocked')
    && (!scope?.category || segmentCategory(segment) === scope.category));
  return scope?.sampleSize === undefined ? pending : pending.slice(0, scope.sampleSize);
}

/** Only unanimous, manually reviewed entries in the same project/context qualify. */
export function reuseApproved(segments: readonly Segment[], ids: ReadonlySet<string>, ctx: ValidationContext): Segment[] {
  const memory = new Map<string, string | null>();
  const key = (segment: Segment) => JSON.stringify([
    segmentCategory(segment), segment.tokenProfile, segment.context.file, segment.context.speaker ?? null,
    segment.context.scene ?? null, segment.sourceHash,
  ]);
  for (const segment of segments) {
    if (segment.status !== 'reviewed' || !segment.target) continue;
    const k = key(segment);
    if (!memory.has(k)) memory.set(k, segment.target);
    else if (memory.get(k) !== segment.target) memory.set(k, null);
  }
  return segments.map((segment) => {
    if (!ids.has(segment.id)) return segment;
    const target = memory.get(key(segment));
    if (!target) return segment;
    const suggested: Segment = { ...segment, target, status: 'translated', translatedBy: 'translation-memory', issues: [] };
    return validateSegments([suggested], ctx).some((issue) => issue.severity === 'error') ? segment : suggested;
  });
}

export function similarApproved(segments: readonly Segment[], wanted: Segment): string | undefined {
  const words = (source: string): Set<string> => new Set(source.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const source = words(wanted.source);
  let best = 0.65;
  let result: string | undefined;
  for (const segment of segments) {
    if (segment.id === wanted.id || segment.status !== 'reviewed' || !segment.target
      || segment.context.file !== wanted.context.file || segmentCategory(segment) !== segmentCategory(wanted)
      || segment.context.speaker !== wanted.context.speaker) continue;
    const other = words(segment.source);
    const common = [...source].filter((word) => other.has(word)).length;
    const score = 2 * common / (source.size + other.size || 1);
    if (score > best) { best = score; result = segment.target; }
  }
  return result;
}

export async function readTranslationSource(deps: PipelineDeps, projectDir: string) {
  const project = await readManifest(projectDir);
  const adapter = deps.adapters.get(project.adapterId);
  if (!adapter) throw failure('ADAPTER_UNAVAILABLE', 'adapter não registrado');
  const game = await readGame(projectDir);
  const work = layout(projectDir).work;
  await mkdir(work, { recursive: true });
  const previous = await loadSegments(projectDir);
  const extracted = await adapter.extract(adapterContext(deps, adapter, game, project, work, new AbortController().signal));
  const merged = mergeIncremental(previous, extracted);
  return { project, adapter, previous, merged };
}

export async function planTranslation(deps: PipelineDeps, projectDir: string, scope?: TranslationScope, refresh = false): Promise<TranslationPlan> {
  const { project, adapter, previous, merged } = await readTranslationSource(deps, projectDir);
  const live = merged.filter((segment) => segment.status !== 'orphaned');
  const old = new Map(previous.map((segment) => [segment.id, segment]));
  const provider = deps.providerFactory(project.translation.providerChain[0] ?? 'mock');
  const glossary = await readGlossary(projectDir), characters = await readCharacters(projectDir);
  const chosen = pendingSelection(merged, scope);
  const ids = new Set(chosen.map((segment) => segment.id));
  const withMemory = reuseApproved(merged, ids, withAdapterValidation({ project, glossary, characters }, adapter));
  const selected = pendingSelection(withMemory, scope).filter((segment) => ids.has(segment.id));
  const legacyCli = adapter.manifest.id === 'unreal-legacy' && provider?.info.kind === 'cli-agent';
  const batches = planBatches(selected, {
    groupRepeated: legacyCli,
    batchSize: project.translation.batchSize,
    sourceLang: project.languages.source, targetLang: project.languages.target,
    glossary, characters,
    ...(project.translation.styleGuide ? { styleGuide: project.translation.styleGuide } : {}),
    ...(live.length >= 1_000 || provider?.info.kind === 'cli-agent' ? { maxBatchChars: legacyCli ? 10_000 : 5_000 } : {}),
  });
  const estimatedInput = batches.reduce((sum, batch) =>
    sum + (provider?.estimateTokens?.(batch.request) ?? Math.ceil(JSON.stringify(batch.request).length / 4)), 0);
  const estimatedOutput = batches.reduce((sum, batch) => sum + batch.segments.reduce(
    (tokens, segment) => tokens + Math.ceil(segment.source.length / 3) + 16, 0), 0);
  if (refresh) await saveSegments(projectDir, merged);
  return {
    detected: live.length, reused: live.filter(ready).length + chosen.length - selected.length,
    new: live.filter((segment) => !old.has(segment.id)).length,
    changed: live.filter((segment) => old.has(segment.id) && old.get(segment.id)?.sourceHash !== segment.sourceHash).length,
    removed: merged.filter((segment) => segment.status === 'orphaned' && old.get(segment.id)?.status !== 'orphaned').length,
    pending: pendingSelection(merged).length, selected: chosen.length,
    estimatedInput, estimatedOutput, categories: [...new Set(live.map(segmentCategory))],
  };
}

/** An explicit edition-to-edition import. Never silently mix project memory,
 * infer review status, or match just because the English string is the same. */
export async function reuseEdition(
  from: string, segments: Segment[], ids: ReadonlySet<string>, ctx: ValidationContext, providerId: string,
): Promise<Segment[]> {
  const donor = await readManifest(from);
  const project = ctx.project;
  if (donor.id === project.id || donor.adapterId !== project.adapterId || project.adapterId !== 'unreal-legacy'
      || donor.languages.source !== project.languages.source || donor.languages.target !== project.languages.target
      || donor.translation.styleGuide !== project.translation.styleGuide) {
    throw failure('WORKSPACE_MISSING', 'A edição de referência precisa usar outro projeto com o mesmo adaptador, idiomas e estilo.');
  }
  const memory = new Map<string, Segment | null>();
  const key = (s: Segment) => JSON.stringify([
    s.tokenProfile, s.context.category, s.context.speaker, s.context.scene?.toLowerCase(),
    s.context.key?.toLowerCase(), s.source, s.protectedTokens,
  ]);
  for (const s of await loadSegments(from)) {
    if (s.status !== 'translated' || !s.target || !s.context.key || !s.context.scene
      || !s.translatedBy?.startsWith(providerId + '/') || s.aiReview?.verdict === 'fix') continue;
    const k = key(s);
    if (!memory.has(k)) memory.set(k, s);
    else if (memory.get(k)?.target !== s.target) memory.set(k, null);
  }
  return segments.map(s => {
    if (s.status !== 'untranslated' || !ids.has(s.id) || s.target) return s;
    const other = memory.get(key(s));
    if (!other?.translatedBy || other.sourceHash !== s.sourceHash) return s;
    const candidate: Segment = { ...s, translatedBy: other.translatedBy, target: other.target, status: 'translated', issues: [] };
    return validateSegments([candidate], ctx).some(i => i.severity === 'error') ? s : candidate;
  });
}

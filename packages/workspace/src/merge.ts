import type { ExtractedSegment, Segment, SegmentStatus } from '@babelforge/contracts';
import { buildSegment } from './build.js';
import { assertTransition } from './status.js';

function moveTo(seg: Segment, to: SegmentStatus): Segment {
  assertTransition(seg.status, to);
  return { ...seg, status: to };
}

/**
 * Merge incremental (reextração após update do jogo). Ordem de saída = ordem da
 * extração nova; órfãos (ids que sumiram) vão ao fim, na ordem original.
 *  - mesmo id + mesmo hash -> mantém (contexto/tokens recalculados da extração)
 *  - mesmo id + hash novo  -> `stale` + previousSource (sem tradução ainda = segue `untranslated`)
 *  - id sumiu              -> `orphaned` (mantido, não aplicável)
 *  - id novo               -> `untranslated`
 * Um órfão que reaparece volta como `translated`/`untranslated` (hash igual) ou `stale` (hash novo).
 */
export function mergeIncremental(existing: readonly Segment[], extracted: readonly ExtractedSegment[]): Segment[] {
  const old = new Map(existing.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const out: Segment[] = [];

  for (const ex of extracted) {
    seen.add(ex.id);
    const fresh = buildSegment(ex);
    const prev = old.get(ex.id);
    if (!prev) {
      out.push(fresh);
      continue;
    }
    const base: Segment = { ...prev, ...fresh, target: prev.target, status: prev.status };
    if (prev.sourceHash === fresh.sourceHash) {
      const restored = prev.status === 'orphaned' ? (prev.target ? 'translated' : 'untranslated') : prev.status;
      out.push(moveTo(base, restored));
    } else if (prev.status === 'untranslated') {
      out.push(base);
    } else {
      const stale = moveTo(base, 'stale');
      out.push({
        ...stale,
        previousSource: prev.status === 'stale' && prev.previousSource ? prev.previousSource : prev.source,
      });
    }
  }

  for (const prev of existing) {
    if (!seen.has(prev.id)) out.push(moveTo(prev, 'orphaned'));
  }
  return out;
}

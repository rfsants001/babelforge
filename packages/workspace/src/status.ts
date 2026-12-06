import type { SegmentStatus } from '@babelforge/contracts';

/** Segmentos que o `apply` do adapter pode aplicar. */
export const APPLICABLE: ReadonlySet<SegmentStatus> = new Set<SegmentStatus>(['translated', 'reviewed']);

export function isApplicable(status: SegmentStatus): boolean {
  return APPLICABLE.has(status);
}

/**
 * Tabela de transições (from -> destinos permitidos). Mesmo estado é sempre no-op válido.
 *
 *  untranslated -> draft | translated | blocked | orphaned
 *  draft        -> untranslated | translated | blocked | stale | orphaned
 *  translated   -> draft | reviewed | blocked | stale | untranslated | orphaned
 *  reviewed     -> translated | blocked | stale | orphaned
 *  blocked      -> untranslated | draft | translated | stale | orphaned
 *  stale        -> untranslated | draft | translated | blocked | orphaned
 *  orphaned     -> untranslated | draft | translated | stale   (id reapareceu na extração)
 *
 * `orphaned` é alcançável de qualquer estado (merge incremental); `stale` só de estados
 * que já têm tradução/rascunho (não de `untranslated`).
 */
export const TRANSITIONS: Readonly<Record<SegmentStatus, readonly SegmentStatus[]>> = {
  untranslated: ['draft', 'translated', 'blocked', 'orphaned'],
  draft: ['untranslated', 'translated', 'blocked', 'stale', 'orphaned'],
  translated: ['draft', 'reviewed', 'blocked', 'stale', 'untranslated', 'orphaned'],
  reviewed: ['translated', 'blocked', 'stale', 'orphaned'],
  blocked: ['untranslated', 'draft', 'translated', 'stale', 'orphaned'],
  stale: ['untranslated', 'draft', 'translated', 'blocked', 'orphaned'],
  orphaned: ['untranslated', 'draft', 'translated', 'stale'],
};

export function canTransition(from: SegmentStatus, to: SegmentStatus): boolean {
  return from === to || TRANSITIONS[from].includes(to);
}

export function assertTransition(from: SegmentStatus, to: SegmentStatus): void {
  if (!canTransition(from, to)) throw new Error(`Invalid segment status transition: ${from} -> ${to}`);
}

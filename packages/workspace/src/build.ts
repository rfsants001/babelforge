import { createHash } from 'node:crypto';
import type { ExtractedSegment, Segment } from '@babelforge/contracts';
import { extractProtectedTokens } from './tokens.js';

/** sha256 hex do texto normalizado em NFC. */
export function sourceHash(text: string): string {
  return createHash('sha256').update(text.normalize('NFC'), 'utf8').digest('hex');
}

/**
 * Constrói um Segment novo a partir da extração. `sourceHash` e `protectedTokens`
 * são SEMPRE calculados aqui — nunca vêm de arquivo.
 */
export function buildSegment(extracted: ExtractedSegment): Segment {
  return {
    id: extracted.id,
    source: extracted.source,
    context: extracted.context,
    tokenProfile: extracted.tokenProfile,
    sourceHash: sourceHash(extracted.source),
    protectedTokens: extractProtectedTokens(extracted.source, extracted.tokenProfile),
    target: '',
    status: 'untranslated',
  };
}

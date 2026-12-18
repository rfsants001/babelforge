export { sourceHash, buildSegment } from './build.js';
export { APPLICABLE, TRANSITIONS, canTransition, assertTransition, isApplicable } from './status.js';
export { mergeIncremental } from './merge.js';
export { atomicReplace, decodeSegment, readSegments, readAllSegments, writeSegments, SegmentFileError } from './store.js';
export {
  extractProtectedTokens,
  protectedTokenRanges,
  compareProtectedTokens,
  registerTokenProfile,
  getTokenProfile,
} from './tokens.js';
export type { TokenRule, TokenProfileDef, TokenComparison } from './tokens.js';

export { installedPatchBaseline } from './patch-baseline.js';
export type { OriginalFile } from './patch-baseline.js';

export { sourceHash, buildSegment } from './build.js';
export { APPLICABLE, TRANSITIONS, canTransition, assertTransition, isApplicable } from './status.js';
export { mergeIncremental } from './merge.js';
export { readSegments, readAllSegments, writeSegments, SegmentFileError } from './store.js';
export {
  extractProtectedTokens,
  compareProtectedTokens,
  registerTokenProfile,
  getTokenProfile,
} from './tokens.js';
export type { TokenRule, TokenProfileDef, TokenComparison } from './tokens.js';

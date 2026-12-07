// Helpers re-exported so adapters (which may only import contracts + adapter-kit)
// do not need to depend on @babelforge/workspace.
export { sourceHash, extractProtectedTokens, buildSegment } from '@babelforge/workspace';
export { runAdapterConformance } from './conformance.js';
export type { ConformanceOptions, ConformanceResult } from './conformance.js';
export { hashTree, listFiles } from './tree.js';

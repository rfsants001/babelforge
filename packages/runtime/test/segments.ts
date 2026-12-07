import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readAllSegments } from '@babelforge/workspace';
import type { Segment } from '@babelforge/contracts';

/** Reads every `translations/*.jsonl` of a project dir (test helper). */
export async function loadSegmentsForTest(projectDir: string): Promise<Segment[]> {
  const dir = join(projectDir, 'translations');
  const out: Segment[] = [];
  for (const n of (await readdir(dir)).filter((f) => f.endsWith('.jsonl')).sort()) out.push(...(await readAllSegments(join(dir, n))));
  return out;
}

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  CompatibilityReportSchema, PatchManifestSchema, ProjectManifestSchema, SegmentSchema,
  TranslationRequestSchema, TranslationResponseSchema,
} from './index.js';

const roots = {
  segment: SegmentSchema,
  'project-manifest': ProjectManifestSchema,
  'patch-manifest': PatchManifestSchema,
  'compatibility-report': CompatibilityReportSchema,
  'translation-request': TranslationRequestSchema,
  'translation-response': TranslationResponseSchema,
} as const;

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'schemas');
mkdirSync(outDir, { recursive: true });
for (const [name, schema] of Object.entries(roots)) {
  const json = z.toJSONSchema(schema, { io: 'input' });
  writeFileSync(join(outDir, `${name}.schema.json`), JSON.stringify(json, null, 2) + '\n');
}

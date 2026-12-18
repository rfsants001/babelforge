import { z } from 'zod';
import { AdapterIdSchema, IsoDateTimeSchema, LangTagSchema, SemverSchema, Sha256Schema, SpdxSchema } from './base.js';
import { StoreSchema } from './game.js';

export const PatchStrategyKindSchema = z.enum(['binary-diff', 'overlay-new-files', 'mod-archive']);
export type PatchStrategyKind = z.infer<typeof PatchStrategyKindSchema>;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** Relative, '/'-normalized path: no absolute, no '..', no backslash, no drive letter, no ADS ':'. */
export const SafeRelativePathSchema = z.string().min(1).superRefine((p, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (p.includes('\0')) fail('NUL byte in path');
  if (p.includes('\\')) fail('backslash not allowed');
  if (p.includes(':')) fail('colon not allowed (drive letter / alternate data stream)');
  if (p.startsWith('/')) fail('absolute path not allowed');
  const segs = p.split('/');
  if (segs.some((s) => s === '..')) fail('".." segment not allowed');
  if (segs.some((s) => s === '')) fail('empty path segment not allowed');
  if (segs.some((s) => s === '.')) fail('"." segment not allowed');
  // Windows silently strips trailing dots/spaces and maps device names anywhere in the tree.
  if (segs.some((s) => /[. ]$/.test(s))) fail('segment ending with dot or space not allowed');
  if (segs.some((s) => WINDOWS_RESERVED.test(s))) fail('Windows reserved device name not allowed');
  if (/[<>"|?*\x00-\x1f]/.test(p)) fail('character invalid on Windows');
});

export const InstalledPatchFilesSchema = z.object({
  receiptVersion: z.literal(1),
  patchId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  files: z.array(z.object({
    path: SafeRelativePathSchema,
    op: z.enum(['diff', 'add', 'remove-added']),
    before: Sha256Schema.nullish(),
    after: Sha256Schema.optional(),
    backup: z.string().regex(/^files\/[0-9]+$/).nullish(),
  })),
});

export const PatchOperationSchema = z.object({
  op: z.enum(['diff', 'add', 'remove-added']),
  path: SafeRelativePathSchema,
  sourceHash: Sha256Schema.optional(), // required for 'diff'
  targetHash: Sha256Schema,
  payload: SafeRelativePathSchema, // e.g. "payload/0001.diff"
}).refine((o) => o.op !== 'diff' || o.sourceHash !== undefined, {
  message: "sourceHash is required for op 'diff'",
  path: ['sourceHash'],
});
export type PatchOperation = z.infer<typeof PatchOperationSchema>;

export const LocateStrategySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('registry'), hive: z.enum(['HKLM', 'HKCU']), key: z.string(), value: z.string() }),
  z.object({ kind: z.literal('steam-library'), appId: z.string() }),
  z.object({ kind: z.literal('epic-manifest'), catalogItemId: z.string() }),
  z.object({ kind: z.literal('gog-registry'), gameId: z.string() }),
  z.object({ kind: z.literal('manual') }),
]);
export type LocateStrategy = z.infer<typeof LocateStrategySchema>;

export const PatchManifestSchema = z.object({
  schemaVersion: z.literal(1),
  patchId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'expected ULID'),
  name: z.string().min(1),
  version: SemverSchema,
  game: z.object({
    title: z.string().min(1),
    stores: z.array(z.object({ store: StoreSchema, appId: z.string().optional() })),
    compatibleBuilds: z.array(z.object({
      storeBuildId: z.string().optional(),
      anchorFile: SafeRelativePathSchema,
      anchorHash: Sha256Schema,
    })).min(1),
    locate: z.array(LocateStrategySchema).min(1),
  }),
  language: z.object({ source: LangTagSchema, target: LangTagSchema }),
  authors: z.array(z.string()),
  translationLicense: SpdxSchema,
  generator: z.object({
    name: z.literal('babelforge'),
    commit: z.string().regex(/^[0-9a-f]{40}$/).optional(),
    version: z.string(),
    adapterId: AdapterIdSchema,
    adapterVersion: z.string(),
  }),
  operations: z.array(PatchOperationSchema),
  createdAt: IsoDateTimeSchema,
  disclaimer: z.string(),
});
export type PatchManifest = z.infer<typeof PatchManifestSchema>;

/** bf-patcher exit codes (SPEC §11): 0 ok, 10 incompatible, 20 failed with rollback ok, 30 rollback failed. */
export const BfPatcherExitCodeSchema = z.union([z.literal(0), z.literal(10), z.literal(20), z.literal(30)]);
export type BfPatcherExitCode = z.infer<typeof BfPatcherExitCodeSchema>;

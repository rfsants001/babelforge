import { z } from 'zod';

export const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/, 'expected lowercase hex sha256');
export type Sha256 = z.infer<typeof Sha256Schema>;

/** BCP 47 language tag: "en", "pt-BR", "ja". */
export const LangTagSchema = z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'invalid BCP 47 tag');
export type LangTag = z.infer<typeof LangTagSchema>;

/** "steam:1234" | "epic:<catalogItemId>" | "gog:<id>" | "xbox:<id>" | "manual:<sha256(path)>" */
export const GameIdSchema = z.string().regex(/^(steam|epic|gog|xbox|manual):\S+$/, 'invalid game id');
export type GameId = z.infer<typeof GameIdSchema>;

export const AdapterIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'invalid adapter id');
export type AdapterId = z.infer<typeof AdapterIdSchema>;

/** "ollama", "openai-compatible:lmstudio", "cli:claude-code" */
export const ProviderIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9.-]*)?$/, 'invalid provider id');
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const SupportLevelSchema = z.enum(['L0', 'L1', 'L2', 'L3', 'L4']);
export type SupportLevel = z.infer<typeof SupportLevelSchema>;

export const StabilitySchema = z.enum(['experimental', 'beta', 'stable']);
export type Stability = z.infer<typeof StabilitySchema>;

export const EvidenceSchema = z.object({
  kind: z.enum(['file', 'dir', 'registry', 'manifest', 'signature']),
  path: z.string(),
  detail: z.string().optional(),
  weight: z.number().min(0).max(1),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export const BfErrorCodeSchema = z.enum([
  'GAME_NOT_FOUND', 'ENGINE_UNKNOWN', 'ADAPTER_UNAVAILABLE',
  'PROTECTED_ENCRYPTED', 'PROTECTED_ANTICHEAT', 'PROTECTED_SIGNED',
  'SOURCE_HASH_MISMATCH', 'WORKSPACE_MISSING', 'VALIDATION_FAILED',
  'PROVIDER_UNAVAILABLE', 'PROVIDER_TIMEOUT', 'PROVIDER_RATE_LIMIT', 'BUDGET_EXCEEDED',
  'BUILD_FAILED', 'VERIFY_FAILED', 'PATCH_TEST_FAILED', 'INSTALLER_FAILED',
  'SIDECAR_FAILED', 'CANCELLED', 'PATCH_CONFLICT', 'PATCH_RECOVERY_REQUIRED', 'GAME_FOLDER_WRITE_FAILED',
  // Model replied but violated the strict JSON protocol (bad JSON, missing/extra/duplicate ids).
  'PROVIDER_BAD_RESPONSE', 'TRANSLATION_INCOMPLETE',
  // Desktop/core: a job is already running for the project; path not approved via the folder dialog.
  'JOB_ALREADY_RUNNING', 'PATH_NOT_APPROVED', 'TEMP_WORKSPACE_UNAVAILABLE',
  'PROVIDER_LOGIN_REQUIRED', 'PROVIDER_MODEL_MISSING', 'USAGE_UNCERTAIN', 'STORAGE_FULL', 'STORAGE_DENIED', 'STORAGE_BUSY', 'LIBRARY_DAMAGED', 'EDIT_CONFLICT', 'PROTECTION_UNKNOWN',
]);
export type BfErrorCode = z.infer<typeof BfErrorCodeSchema>;

export const BfErrorSchema = z.object({
  code: BfErrorCodeSchema,
  message: z.string(),
  hint: z.string().optional(),
  cause: z.unknown().optional(),
});
export type BfError = z.infer<typeof BfErrorSchema>;

export type Result<T, E = BfError> = { ok: true; value: T } | { ok: false; error: E };

/** Builds a Zod schema for Result<T, BfError>. */
export function resultSchema<T extends z.ZodType>(value: T) {
  return z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), value }),
    z.object({ ok: z.literal(false), error: BfErrorSchema }),
  ]);
}

export const IsoDateTimeSchema = z.iso.datetime({ offset: true });
export const SemverSchema = z.string().regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/, 'invalid semver');
/** SPDX license identifier (loose check). */
export const SpdxSchema = z.string().regex(/^[A-Za-z0-9.+-]+( (AND|OR|WITH) [A-Za-z0-9.+-]+)*$/, 'invalid SPDX id');

/** Minimal logger contract used by adapters (concrete implementation: T-007). */
export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

/** Report file and database errors without exposing raw paths or content. */
export function storageError(error: unknown): BfError | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return;
  if (/^(ENOSPC|EDQUOT|SQLITE_FULL)$/.test(code)) return { code: 'STORAGE_FULL', message: 'Insufficient disk space' };
  if (/^(EACCES|EPERM|EROFS|SQLITE_(READONLY|PERM|CANTOPEN))(_|$)/.test(code)) return { code: 'STORAGE_DENIED', message: 'Write access denied' };
  if (/^(EBUSY|SQLITE_(BUSY|LOCKED))(_|$)/.test(code)) return { code: 'STORAGE_BUSY', message: 'Resource locked' };
  if (code.startsWith('SQLITE_') || code === 'EIO') return { code: 'WORKSPACE_MISSING', message: 'Storage operation failed' };
  return;
}

/** Only the local machine may receive plain HTTP requests. */
export function safeAiEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash || url.search) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)));
  } catch { return false; }
}

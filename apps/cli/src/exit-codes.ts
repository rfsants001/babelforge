import type { BfErrorCode } from '@babelforge/contracts';

/**
 * Stable exit codes (part of the CLI contract; agents rely on them). Never renumber, only add.
 *   0 ok
 *   1 unexpected internal error
 *   2 usage error (bad command/option)
 *  10 game or workspace not found        11 engine unknown / no adapter
 *  12 protected game (encrypted, anti-cheat, signed)   13 source hash mismatch (game changed)
 *  20 validation failed (blocking issues) or translation incomplete
 *  30 provider unavailable / timeout / bad response / rate limit / budget
 *  40 build or verify failed             41 patch test failed
 *  42 installer failed                   43 sidecar failed
 *  44 temporary workspace unavailable    45 installed patch conflict
 *  46 patch recovery required           47 game folder write failed
 * 130 cancelled (SIGINT)
 */
export const EXIT = { ok: 0, internal: 1, usage: 2, cancelled: 130 } as const;

const BY_CODE: Record<BfErrorCode, number> = {
  GAME_NOT_FOUND: 10,
  LIBRARY_DAMAGED: 10,
  PROTECTION_UNKNOWN: 12,
  EDIT_CONFLICT: 21,
  STORAGE_DENIED: 48,
  STORAGE_FULL: 49,
  USAGE_UNCERTAIN: 51,
  STORAGE_BUSY: 50,
  WORKSPACE_MISSING: 10,
  ENGINE_UNKNOWN: 11,
  ADAPTER_UNAVAILABLE: 11,
  PROTECTED_ENCRYPTED: 12,
  PROTECTED_ANTICHEAT: 12,
  PROTECTED_SIGNED: 12,
  SOURCE_HASH_MISMATCH: 13,
  VALIDATION_FAILED: 20,
  TRANSLATION_INCOMPLETE: 20,
  JOB_ALREADY_RUNNING: 21,
  PATH_NOT_APPROVED: 2,
  PROVIDER_UNAVAILABLE: 30,
  PROVIDER_TIMEOUT: 30,
  PROVIDER_RATE_LIMIT: 30,
  PROVIDER_LOGIN_REQUIRED: 30,
  PROVIDER_MODEL_MISSING: 30,
  PROVIDER_BAD_RESPONSE: 30,
  BUDGET_EXCEEDED: 30,
  BUILD_FAILED: 40,
  VERIFY_FAILED: 40,
  PATCH_TEST_FAILED: 41,
  INSTALLER_FAILED: 42,
  SIDECAR_FAILED: 43,
  TEMP_WORKSPACE_UNAVAILABLE: 44,
  PATCH_CONFLICT: 45,
  PATCH_RECOVERY_REQUIRED: 46,
  GAME_FOLDER_WRITE_FAILED: 47,
  CANCELLED: 130,
};

export function exitCodeFor(code: BfErrorCode): number {
  return BY_CODE[code];
}

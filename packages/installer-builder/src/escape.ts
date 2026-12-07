/**
 * Escapes an arbitrary string for use INSIDE a double-quoted NSIS string.
 *
 * - control characters and line separators become a space, so a value can never start a new
 *   script line (the only way to inject a directive such as `!system`);
 * - `$` becomes `$$`, which also disarms `${DEFINE}`, `$(LangString)` and `$VARIABLE`;
 * - `"` becomes `$\"`, so the value cannot close the string.
 *
 * Only use the result between double quotes. Never in single-quoted, backtick-quoted or bare context.
 */
export function nsisString(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\$/g, () => '$$')
    .replace(/"/g, () => '$\\"');
}

/** Windows path form (`a/b` -> `a\b`) of a manifest-relative path, escaped for a quoted NSIS string. */
export function nsisRelPath(rel: string): string {
  return nsisString(rel.split('/').join('\\'));
}

/** Replacement for characters that are invalid in a Windows file name, for default folder suggestions. */
export function safeFolderName(title: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are invalid in Windows names
  const s = title.replace(/[\u0000-\u001f\\/:*?"<>|]+/g, '-').replace(/[. ]+$/g, '').trim();
  return s.length > 0 ? s : 'Game';
}

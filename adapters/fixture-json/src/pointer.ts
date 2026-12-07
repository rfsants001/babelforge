/** RFC 6901 JSON Pointer helpers (only what the adapter needs). */

export function escapeToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

export function toPointer(tokens: readonly string[]): string {
  return tokens.map((t) => `/${escapeToken(t)}`).join('');
}

export function parsePointer(pointer: string): string[] {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) throw new Error(`invalid JSON pointer: ${pointer}`);
  return pointer
    .slice(1)
    .split('/')
    .map((t) => t.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** Sets a string at an existing pointer. Throws when the path does not exist. */
export function setAtPointer(root: unknown, pointer: string, value: string): void {
  const tokens = parsePointer(pointer);
  const last = tokens.pop();
  if (last === undefined) throw new Error('cannot replace the document root');
  let node = root as Record<string, unknown> | unknown[];
  for (const t of tokens) {
    const next = (node as Record<string, unknown>)[t];
    if (next === null || typeof next !== 'object') throw new Error(`pointer not found: ${pointer}`);
    node = next as Record<string, unknown> | unknown[];
  }
  if (typeof (node as Record<string, unknown>)[last] !== 'string') throw new Error(`no string at pointer: ${pointer}`);
  (node as Record<string, unknown>)[last] = value;
}

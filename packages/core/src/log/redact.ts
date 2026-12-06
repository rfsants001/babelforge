const SENSITIVE_KEY = /api[-_]?key|authorization|token|password|secret|cookie/i;
const TEXT_KEYS = new Set(['source', 'target', 'text', 'prompt']);
const SECRET_VALUE =
  /sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{20,}|Bearer\s+\S+/;

export const REDACTED = '[REDACTED]';

export function redact(value: unknown, showText: boolean): unknown {
  return walk(value, showText, new WeakSet<object>());
}

function walk(value: unknown, showText: boolean, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return SECRET_VALUE.test(value) ? REDACTED : value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return String(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((v) => walk(v, showText, seen));
    const out: Record<string, unknown> = {};
    if (value instanceof Error) {
      out['name'] = value.name;
      out['message'] = walk(value.message, showText, seen);
      if (value.stack !== undefined) out['stack'] = walk(value.stack, showText, seen);
    }
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(k)) out[k] = REDACTED;
      else if (TEXT_KEYS.has(k.toLowerCase()) && !showText)
        out[k] = { redacted: 'text', len: typeof v === 'string' ? v.length : (JSON.stringify(v)?.length ?? 0) };
      else out[k] = walk(v, showText, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

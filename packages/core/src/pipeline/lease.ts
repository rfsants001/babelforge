import { AsyncLocalStorage } from 'node:async_hooks';
import { resolve } from 'node:path';
import { acquireProjectLease } from '@babelforge/storage';
import { failure } from './errors.js';

const current = new AsyncLocalStorage<{ key: string; active: boolean }>();
const pending = new Map<string, Promise<void>>();

/** The CLI and desktop share the same lease. Queue local edits without blocking the event loop. */
export async function withProjectWrite<T>(dir: string, run: () => Promise<T>, queue = false): Promise<T> {
  const key = resolve(dir);
  const held = current.getStore();
  if (held?.active && held.key === key) return run();
  const previous = pending.get(key);
  if (previous && !queue) throw failure('JOB_ALREADY_RUNNING', 'Project already in use');
  let done!: () => void;
  const tail = new Promise<void>((finish) => { done = finish; });
  pending.set(key, tail);
  const token = { key, active: true };
  try {
    if (previous) await previous;
    const release = await acquireProjectLease(key);
    try { return await current.run(token, run); }
    finally { token.active = false; release(); }
  } finally {
    done();
    if (pending.get(key) === tail) pending.delete(key);
  }
}

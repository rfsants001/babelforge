import { EVENT_ALLOWLIST, INVOKE_ALLOWLIST, WIRE_EVENT_PREFIX, WIRE_INVOKE } from '../shared/allowlist.js';

/** Subconjunto de ipcRenderer usado pela ponte (facilita testar sem Electron). */
export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
}

/** API exposta ao renderer como `window.bf`. Nada além disso cruza a ponte. */
export interface BfBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  on(event: string, cb: (payload: unknown) => void): () => void;
}

export function createBfBridge(
  ipc: IpcRendererLike,
  invokeAllow: ReadonlySet<string> = INVOKE_ALLOWLIST,
  eventAllow: ReadonlySet<string> = EVENT_ALLOWLIST,
): BfBridge {
  return Object.freeze({
    invoke(channel: string, payload?: unknown): Promise<unknown> {
      if (typeof channel !== 'string' || !invokeAllow.has(channel)) {
        return Promise.reject(new Error(`IPC channel not allowed: ${String(channel)}`));
      }
      return ipc.invoke(WIRE_INVOKE, channel, payload);
    },
    on(event: string, cb: (payload: unknown) => void): () => void {
      if (typeof event !== 'string' || !eventAllow.has(event)) {
        throw new Error(`IPC event not allowed: ${String(event)}`);
      }
      if (typeof cb !== 'function') throw new Error('IPC listener must be a function');
      const wire = WIRE_EVENT_PREFIX + event;
      // O IpcRendererEvent nunca é repassado ao renderer (evita vazar sender/ports).
      const listener = (_e: unknown, payload?: unknown): void => cb(payload);
      ipc.on(wire, listener);
      return () => {
        ipc.removeListener(wire, listener);
      };
    },
  });
}

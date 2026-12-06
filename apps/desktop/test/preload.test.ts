import { IpcChannels, IpcEventChannels } from '@babelforge/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createBfBridge, type IpcRendererLike } from '../src/preload/bridge.js';
import { EVENT_ALLOWLIST, INVOKE_ALLOWLIST, WIRE_INVOKE, buildAllowlist } from '../src/shared/allowlist.js';

function fakeIpc() {
  const listeners = new Map<string, (e: unknown, ...a: unknown[]) => void>();
  const ipc: IpcRendererLike = {
    invoke: vi.fn(async () => ({ ok: true })),
    on: vi.fn((c, l) => void listeners.set(c, l)),
    removeListener: vi.fn((c) => void listeners.delete(c)),
  };
  return { ipc, listeners };
}

describe('allowlist', () => {
  it('is built from the contract channels, nothing more', () => {
    expect([...INVOKE_ALLOWLIST].sort()).toEqual(Object.keys(IpcChannels).sort());
    expect([...EVENT_ALLOWLIST].sort()).toEqual(Object.keys(IpcEventChannels).sort());
    expect(buildAllowlist({ a: 1, b: 2 })).toEqual(new Set(['a', 'b']));
  });
});

describe('preload bridge', () => {
  it('exposes only invoke and on', () => {
    const bridge = createBfBridge(fakeIpc().ipc);
    expect(Object.keys(bridge).sort()).toEqual(['invoke', 'on']);
    expect(Object.isFrozen(bridge)).toBe(true);
  });

  it('forwards allowlisted channels and blocks the rest', async () => {
    const { ipc } = fakeIpc();
    const bridge = createBfBridge(ipc);
    await bridge.invoke('library.scan', {});
    expect(ipc.invoke).toHaveBeenCalledWith(WIRE_INVOKE, 'library.scan', {});
    await expect(bridge.invoke('shell.openExternal', 'x')).rejects.toThrow(/not allowed/);
    await expect(bridge.invoke('constructor')).rejects.toThrow(/not allowed/);
    expect(ipc.invoke).toHaveBeenCalledTimes(1);
  });

  it('subscribes only to allowlisted events, hides the IPC event object, and unsubscribes', () => {
    const { ipc, listeners } = fakeIpc();
    const bridge = createBfBridge(ipc);
    expect(() => bridge.on('evil', () => undefined)).toThrow(/not allowed/);
    const cb = vi.fn();
    const off = bridge.on('pipeline', cb);
    listeners.get('bf:event:pipeline')?.({ sender: 'secret' }, { type: 'job.started' });
    expect(cb).toHaveBeenCalledWith({ type: 'job.started' });
    off();
    expect(listeners.size).toBe(0);
  });
});

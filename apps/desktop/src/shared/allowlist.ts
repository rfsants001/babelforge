import { IpcChannels, IpcEventChannels } from '@babelforge/contracts';

/** Constrói a allowlist (conjunto imutável) a partir das chaves de um mapa de canais. */
export function buildAllowlist(channels: object): ReadonlySet<string> {
  return new Set(Object.keys(channels));
}

/** Canais de request/response permitidos (fonte: contracts/ipc.ts). */
export const INVOKE_ALLOWLIST: ReadonlySet<string> = buildAllowlist(IpcChannels);
/** Canais de evento main -> renderer permitidos. */
export const EVENT_ALLOWLIST: ReadonlySet<string> = buildAllowlist(IpcEventChannels);

/** Único canal físico do Electron usado para invoke; o nome lógico vai no payload. */
export const WIRE_INVOKE = 'bf:invoke';
/** Prefixo dos canais físicos de evento. */
export const WIRE_EVENT_PREFIX = 'bf:event:';

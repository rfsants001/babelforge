import { Injectable } from '@angular/core';
import type { IpcChannel, IpcEventChannel, IpcRequest, IpcResponse } from '@babelforge/contracts';

/** Forma de `window.bf`, exposta pelo preload (a única ponte renderer <-> main). */
export interface BfBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  on(event: string, cb: (payload: unknown) => void): () => void;
}

declare global {
  interface Window {
    bf?: BfBridge;
  }
}

/** Cliente tipado sobre `window.bf`. Tipos vêm de @babelforge/contracts (somente `import type`). */
@Injectable({ providedIn: 'root' })
export class BfApiService {
  private get bridge(): BfBridge {
    const bf = window.bf;
    if (!bf) throw new Error('window.bf unavailable (not running inside Babelforge desktop)');
    return bf;
  }

  /** O main valida request e response com os schemas Zod do canal; aqui só tipamos. */
  invoke<C extends IpcChannel>(channel: C, request: IpcRequest<C>): Promise<IpcResponse<C>> {
    return this.bridge.invoke(channel, request) as Promise<IpcResponse<C>>;
  }

  /** Assina um evento do main; devolve a função de cancelamento. */
  on(event: IpcEventChannel, cb: (payload: unknown) => void): () => void {
    return this.bridge.on(event, cb);
  }
}

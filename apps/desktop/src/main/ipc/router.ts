import { BfErrorCodeSchema, IpcChannels, type BfError, type IpcChannel, type IpcRequest, type IpcResponse } from '@babelforge/contracts';

export type ChannelHandler<C extends IpcChannel> = (req: IpcRequest<C>) => Promise<IpcResponse<C>> | IpcResponse<C>;

/** Um handler por canal do contrato: o compilador força cobertura total. */
export type HandlerMap = { [C in IpcChannel]: ChannelHandler<C> };

export class UnknownChannelError extends Error {
  constructor(channel: unknown) {
    super(`unknown IPC channel: ${typeof channel === 'string' ? channel : typeof channel}`);
    this.name = 'UnknownChannelError';
  }
}

function fail(error: BfError): { ok: false; error: BfError } {
  return { ok: false, error };
}

function isChannel(channel: unknown): channel is IpcChannel {
  return typeof channel === 'string' && Object.hasOwn(IpcChannels, channel);
}

/**
 * Despacha chamadas do renderer: canal fora do contrato é rejeitado (throw),
 * payload é validado com o schema Zod do canal antes de qualquer handler,
 * e a resposta do handler também é validada. Sempre devolve um Result.
 */
export function createRouter(handlers: HandlerMap) {
  return async function dispatch(channel: unknown, payload: unknown): Promise<unknown> {
    if (!isChannel(channel)) throw new UnknownChannelError(channel);
    const spec = IpcChannels[channel];

    const parsed = spec.request.safeParse(payload ?? {});
    if (!parsed.success) {
      return fail({
        code: 'VALIDATION_FAILED',
        message: `invalid request for ${channel}`,
        hint: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '),
      });
    }

    let out: unknown;
    try {
      const handler = handlers[channel] as (req: unknown) => unknown;
      out = await handler(parsed.data);
    } catch (e) {
      // Detalhes internos (paths, stack) não cruzam a fronteira. Só erros do core (com `code`
      // do contrato) mantêm o código, para a UI mostrar a mensagem i18n certa.
      const code = BfErrorCodeSchema.safeParse((e as { code?: unknown } | null)?.code);
      if (code.success) return fail({ code: code.data, message: `${channel} failed` });
      return fail({ code: 'SIDECAR_FAILED', message: `internal error handling ${channel}` });
    }

    const checked = spec.response.safeParse(out);
    if (!checked.success) {
      return fail({ code: 'VALIDATION_FAILED', message: `handler for ${channel} returned an invalid response` });
    }
    return checked.data;
  };
}

export type Router = ReturnType<typeof createRouter>;

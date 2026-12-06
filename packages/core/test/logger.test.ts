import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../src/index.js';
import type { LogLevel } from '../src/index.js';

function setup(level: LogLevel = 'debug', debugText = false) {
  const lines: string[] = [];
  const log = createLogger({ level, debugText, sink: (l) => lines.push(l) });
  const last = () => JSON.parse(lines[lines.length - 1] as string) as Record<string, any>;
  return { log, lines, last };
}

describe('logger', () => {
  it('emits JSON lines with ts, level, msg and fields', () => {
    const { log, last } = setup();
    log.info('hello', { a: 1 });
    const r = last();
    expect(r).toMatchObject({ level: 'info', msg: 'hello', a: 1 });
    expect(new Date(r['ts']).toString()).not.toBe('Invalid Date');
  });

  it('respects level filtering', () => {
    const { log, lines } = setup('warn');
    log.debug('d');
    log.info('i');
    log.warn('w');
    log.error('e');
    expect(lines).toHaveLength(2);
  });

  it('emits all four levels at debug', () => {
    const { log, lines } = setup('debug');
    log.debug('d');
    log.info('i');
    log.warn('w');
    log.error('e');
    expect(lines).toHaveLength(4);
  });

  it('child merges bound fields', () => {
    const { log, last } = setup();
    log.child({ jobId: 'j1' }).child({ x: 2 }).info('m', { y: 3 });
    expect(last()).toMatchObject({ jobId: 'j1', x: 2, y: 3 });
  });

  it('defaults sink to stderr', () => {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    createLogger({ level: 'info' }).info('to-stderr');
    expect(spy).toHaveBeenCalledOnce();
    expect(String(spy.mock.calls[0]?.[0])).toContain('to-stderr');
    spy.mockRestore();
  });

  it('redacts sensitive keys case-insensitively, nested and in arrays', () => {
    const { log, last } = setup();
    log.info('x', {
      apiKey: 'a',
      API_KEY: 'b',
      'api-key': 'c',
      Authorization: 'd',
      nested: { accessToken: 'e', deep: [{ Password: 'f' }, { clientSecret: 'g' }, { Cookie: 'h' }], ok: 'fine' },
    });
    const r = last();
    expect(r.apiKey).toBe('[REDACTED]');
    expect(r.API_KEY).toBe('[REDACTED]');
    expect(r['api-key']).toBe('[REDACTED]');
    expect(r.Authorization).toBe('[REDACTED]');
    expect(r.nested.accessToken).toBe('[REDACTED]');
    expect(r.nested.deep.map((o: any) => Object.values(o)[0])).toEqual(['[REDACTED]', '[REDACTED]', '[REDACTED]']);
    expect(r.nested.ok).toBe('fine');
  });

  it('redacts secret-looking values under innocent keys and in msg', () => {
    const { log, last } = setup();
    log.info('Bearer abc.def.ghi', {
      a: 'sk-abcdefghijklmnopqrstuvwxyz',
      b: 'sk-ant-api03-abcdefghijkl',
      c: 'ghp_abcdefghijklmnopqrstuvwxyz0123',
      d: 'AIzaSyAbcdefghijklmnopqrstuvwxyz012',
      e: 'Authorization: Bearer xyz123',
      list: ['sk-abcdefghijklmnopqrstuvwxyz', 'safe'],
      safe: 'hello world',
    });
    const r = last();
    expect(r.msg).toBe('[REDACTED]');
    for (const k of ['a', 'b', 'c', 'd', 'e']) expect(r[k]).toBe('[REDACTED]');
    expect(r.list).toEqual(['[REDACTED]', 'safe']);
    expect(r.safe).toBe('hello world');
  });

  it('redacts secrets inside Error objects', () => {
    const { log, last } = setup();
    const err = new Error('failed with sk-abcdefghijklmnopqrstuvwxyz') as Error & { token?: string };
    err.token = 'tok';
    log.error('boom', { err });
    const e = last().err;
    expect(e.name).toBe('Error');
    expect(e.message).toBe('[REDACTED]');
    expect(e.token).toBe('[REDACTED]');
    expect(typeof e.stack).toBe('string');
  });

  it('handles Error without stack', () => {
    const { log, last } = setup();
    const err = new Error('plain');
    delete (err as { stack?: string }).stack;
    log.error('boom', { err });
    expect(last().err).toEqual({ name: 'Error', message: 'plain' });
  });

  it('hides game text fields unless debug level AND debugText', () => {
    const fields = { source: 'Hello', target: 'Olá!!', text: 'abc', prompt: 'p', n: { Text: 'xy' }, other: 'keep' };
    for (const [level, dt] of [
      ['debug', false],
      ['info', true],
      ['info', false],
    ] as const) {
      const { log, last } = setup(level, dt);
      log[level]('m', fields);
      const r = last();
      expect(r.source).toEqual({ redacted: 'text', len: 5 });
      expect(r.target).toEqual({ redacted: 'text', len: 5 });
      expect(r.text).toEqual({ redacted: 'text', len: 3 });
      expect(r.prompt).toEqual({ redacted: 'text', len: 1 });
      expect(r.n.Text).toEqual({ redacted: 'text', len: 2 });
      expect(r.other).toBe('keep');
    }
    const { log, last } = setup('debug', true);
    log.debug('m', fields);
    expect(last()).toMatchObject({ source: 'Hello', target: 'Olá!!', text: 'abc', prompt: 'p' });
  });

  it('computes len for non-string text values', () => {
    const { log, last } = setup('info');
    log.info('m', { text: { a: 1 }, source: undefined });
    const r = last();
    expect(r.text.len).toBe(7);
    expect(r.source).toEqual({ redacted: 'text', len: 0 });
  });

  it('keeps secret redaction even when debug text is shown', () => {
    const { log, last } = setup('debug', true);
    log.debug('m', { text: 'sk-abcdefghijklmnopqrstuvwxyz' });
    expect(last().text).toBe('[REDACTED]');
  });

  it('never throws on circular objects', () => {
    const { log, last } = setup();
    const a: any = { name: 'a' };
    a.self = a;
    a.arr = [a];
    expect(() => log.info('c', { a })).not.toThrow();
    const r = last();
    expect(r.a.self).toBe('[Circular]');
    expect(r.a.arr[0]).toBe('[Circular]');
  });

  it('does not mark repeated (non-circular) references as circular', () => {
    const { log, last } = setup();
    const shared = { v: 1 };
    log.info('s', { x: shared, y: shared });
    expect(last()).toMatchObject({ x: { v: 1 }, y: { v: 1 } });
  });

  it('handles bigint, functions, symbols and primitives', () => {
    const { log, last } = setup();
    log.info('p', { b: 10n, f: function foo() {}, s: Symbol('s'), n: null, u: true, num: 3 });
    const r = last();
    expect(r.b).toBe('10');
    expect(r.f).toContain('foo');
    expect(r.s).toBe('Symbol(s)');
    expect(r).toMatchObject({ n: null, u: true, num: 3 });
  });

  it('never throws when a field getter throws', () => {
    const { log, last } = setup();
    expect(() =>
      log.info('t', {
        bad: {
          get v(): string {
            throw new Error('getter');
          },
        },
      }),
    ).not.toThrow();
    expect(last().msg).toBe('[Unserializable]');
  });
});

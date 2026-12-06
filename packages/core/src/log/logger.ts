import type { Logger } from '@babelforge/contracts';
import { redact } from './redact.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogSink = (line: string) => void;

export interface LoggerOptions {
  level: LogLevel;
  /** Receives one JSON line (no trailing newline). Default: stderr. */
  sink?: LogSink;
  /** Game text fields are shown only when level=debug AND debugText=true. */
  debugText?: boolean;
}

export interface BfLogger extends Logger {
  child(fields: Record<string, unknown>): BfLogger;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const stderrSink: LogSink = (line) => {
  process.stderr.write(`${line}\n`);
};

export function createLogger(opts: LoggerOptions): BfLogger {
  const sink = opts.sink ?? stderrSink;
  const showText = opts.level === 'debug' && opts.debugText === true;
  const build = (bound: Record<string, unknown>): BfLogger => {
    const emit = (level: LogLevel, msg: string, fields?: Record<string, unknown>): void => {
      if (ORDER[level] < ORDER[opts.level]) return;
      const ts = new Date().toISOString();
      let line: string;
      try {
        const safe = redact({ ...bound, ...fields }, showText) as Record<string, unknown>;
        line = JSON.stringify({ ts, level, msg: redact(msg, showText), ...safe });
      } catch {
        line = JSON.stringify({ ts, level, msg: '[Unserializable]' });
      }
      sink(line);
    };
    return {
      debug: (m, f) => emit('debug', m, f),
      info: (m, f) => emit('info', m, f),
      warn: (m, f) => emit('warn', m, f),
      error: (m, f) => emit('error', m, f),
      child: (f) => build({ ...bound, ...f }),
    };
  };
  return build({});
}

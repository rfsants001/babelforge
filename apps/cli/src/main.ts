#!/usr/bin/env node
import { runCli } from './cli.js';

const abort = new AbortController();
let interrupted = false;
process.on('SIGINT', () => {
  if (interrupted) process.exit(130);
  interrupted = true;
  process.stderr.write('\ninterrompido: terminando o estágio atual (Ctrl+C de novo força a saída)\n');
  abort.abort();
});
process.on('SIGTERM', () => abort.abort());

const code = await runCli(
  process.argv.slice(2),
  {
    stdout: (t) => void process.stdout.write(t),
    stderr: (t) => void process.stderr.write(t),
    env: process.env,
    cwd: process.cwd(),
  },
  abort.signal,
);
process.exitCode = code;

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  ExchangeDocumentSchema, GameInstallSchema, MAX_EXCHANGE_BYTES, SafeRelativePathSchema,
  type ExchangeDocument, type ExchangeFormat, type ExchangeSummary, type GlossaryEntry,
  type ProjectManifest, type Segment, type ValidationContext,
} from '@babelforge/contracts';
import { PathGuard } from '@babelforge/game-library';
import { validateSegments } from '@babelforge/validation';
import { protectedTokenRanges } from '@babelforge/workspace';
import { z } from 'zod';

async function buildFingerprint(projectDir: string): Promise<string> {
  const inspect = z.object({ game: GameInstallSchema }).parse(
    JSON.parse(await readFile(join(projectDir, '.babelforge', 'inspect.json'), 'utf8')),
  );
  const { game } = inspect;
  const executable = SafeRelativePathSchema.parse(game.executables[0]);
  const path = resolve(game.installDir, executable);
  if (!(await PathGuard.isInside(game.installDir, path))) throw new Error('game anchor is outside its directory');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

const xml = (value: string): string => {
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13)
      || (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff) {
      throw new Error('text contains invalid XML characters');
    }
  }
  return value.replace(/[<>&"'\r]/g, (char) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;', '\r': '&#13;' })[char]!);
};

function inline(value: string, profile: Segment['tokenProfile'], identify: (literal: string) => number | undefined): string {
  let cursor = 0;
  let result = '';
  for (const token of protectedTokenRanges(value, profile)) {
    const literal = value.slice(token.start, token.end);
    const id = identify(literal);
    result += xml(value.slice(cursor, token.start));
    result += id === undefined ? xml(literal) : '<ph id="' + id + '" equiv="' + xml(literal) + '"/>';
    cursor = token.end;
  }
  return result + xml(value.slice(cursor));
}

function xliff(document: ExchangeDocument, segments: ReadonlyMap<string, Segment>): string {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" xmlns:bf="urn:babelforge:exchange:1" version="2.1" srcLang="'
      + xml(document.sourceLang) + '" trgLang="' + xml(document.targetLang) + '">',
    '<file id="translations" bf:build="' + document.build + '" bf:adapter="' + xml(document.adapterId) + '">'];
  for (const [i, item] of document.entries.entries()) {
    const source = segments.get(item.id)!;
    const ids = new Map<string, number[]>();
    let id = 0;
    const original = inline(source.source, source.tokenProfile, (literal) => {
      const next = ++id;
      const occurrences = ids.get(literal) ?? [];
      occurrences.push(next);
      ids.set(literal, occurrences);
      return next;
    });
    const translated = inline(item.target, source.tokenProfile, (literal) => ids.get(literal)?.shift());
    lines.push('<unit id="u' + i + '" name="' + xml(item.id) + '" bf:hash="' + item.sourceHash
      + '" canResegment="no" xml:space="preserve"><segment><source>' + original
      + '</source><target>' + translated + '</target></segment></unit>');
  }
  lines.push('</file>', '</xliff>');
  return lines.join('\n');
}

export async function exportProject(
  projectDir: string, outputDir: string, format: ExchangeFormat, project: ProjectManifest,
  segments: readonly Segment[], glossary: GlossaryEntry[],
): Promise<string> {
  const live = segments.filter((segment) => segment.status !== 'orphaned' && segment.status !== 'stale' && segment.target);
  const document = ExchangeDocumentSchema.parse({
    version: 1, format, adapterId: project.adapterId, build: await buildFingerprint(projectDir),
    sourceLang: project.languages.source, targetLang: project.languages.target,
    entries: live.map(({ id, sourceHash, target, status }) => ({ id, sourceHash, target, reviewed: status === 'reviewed' })),
    ...(format === 'backup' ? { glossary } : {}),
  });
  const content = format === 'backup' ? JSON.stringify(document) : xliff(document, new Map(live.map((segment) => [segment.id, segment])));
  if (Buffer.byteLength(content) > MAX_EXCHANGE_BYTES) throw new Error('exchange file exceeds the size limit');
  const suffix = format === 'backup' ? '.bfproj' : '.xlf';
  const file = join(outputDir, 'Babelforge-' + format + '-' + randomUUID().slice(0, 8) + suffix);
  await writeFile(file, content, { flag: 'wx', mode: 0o600, encoding: 'utf8' });
  return file;
}

export async function mergeExchange(
  projectDir: string, document: ExchangeDocument, ctx: ValidationContext, current: readonly Segment[],
): Promise<{ segments: Segment[]; glossary: GlossaryEntry[]; summary: ExchangeSummary }> {
  if (Buffer.byteLength(JSON.stringify(document)) > MAX_EXCHANGE_BYTES) throw new Error('exchange file exceeds the size limit');
  const { project } = ctx;
  if (document.adapterId !== project.adapterId || document.sourceLang !== project.languages.source
    || document.targetLang !== project.languages.target || document.build !== await buildFingerprint(projectDir)) {
    throw new Error('exchange file is for another build, adapter or language');
  }
  const entries = new Map(document.entries.map((entry) => [entry.id, entry]));
  if (entries.size !== document.entries.length) throw new Error('duplicate segment IDs');
  const summary: ExchangeSummary = { applicable: 0, conflicts: 0, skipped: entries.size, glossaryAdded: 0 };
  const glossary = [...ctx.glossary];
  const terms = new Set(glossary.map((entry) => entry.term.toLowerCase()));
  if (document.format === 'backup') for (const term of document.glossary ?? []) {
    const key = term.term.toLowerCase();
    if (!terms.has(key)) { terms.add(key); glossary.push(term); summary.glossaryAdded++; }
  }
  const segments = current.map((segment) => {
    const entry = entries.get(segment.id);
    if (!entry || entry.sourceHash !== segment.sourceHash || segment.status === 'orphaned') return segment;
    if (segment.status === 'reviewed' && segment.target !== entry.target) {
      summary.skipped--; summary.conflicts++;
      return segment;
    }
    if (segment.target === entry.target && (segment.status === 'reviewed' || (segment.status === 'translated' && !entry.reviewed))) return segment;
    const { aiReview: _review, issues: _issues, ...unchanged } = segment;
    void _review;
    void _issues;
    const next: Segment = {
      ...unchanged, target: entry.target,
      status: document.format === 'backup' && entry.reviewed ? 'reviewed' : 'translated',
      ...(segment.target && segment.target !== entry.target
        ? { history: [{ target: segment.target, at: new Date().toISOString() }, ...(segment.history ?? [])].slice(0, 10) }
        : {}),
    };
    if (validateSegments([next], { ...ctx, glossary }).some((issue) => issue.severity === 'error')) return segment;
    summary.skipped--; summary.applicable++;
    return next;
  });
  return { segments, glossary, summary };
}

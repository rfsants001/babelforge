import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { extractPatchPackage, readPatchPackage, runPatcher } from '@babelforge/patch-builder';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTools } from '@babelforge/runtime';
import { createMockProvider, type MockProviderOptions } from '@babelforge/provider-mock';
import type { BfError, CompatibilityReport, GameInstall, GameRemovalInfo, PipelineEvent, ProjectManifest, SegmentView, TranslationInstallState, TranslationProvider, ValidationIssue } from '@babelforge/contracts';
import type { Runtime } from '@babelforge/runtime';
import type { PipelineTools } from '@babelforge/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiSettings } from '../src/main/ai-settings.js';
import { RealCore } from '../src/main/ipc/real-core.js';
import { createRouter } from '../src/main/ipc/router.js';
import { pseudolocalize } from '../src/main/ipc/test-patch.js';
import { openAppRuntime } from '../src/main/real-runtime.js';

const here = dirname(fileURLToPath(import.meta.url));
const GAME = join(here, '../../../fixtures/fixture-game-json/game');
const SIDECARS = join(here, '../../../sidecars');

let root: string;
let patcherExe: string;
let patcherBin: string;

/** Minimal PE stub when the cross-compiled bf-patcher.exe is not around (same trick as the runtime tests). */
async function peStub(dir: string): Promise<string> {
  const stub = Buffer.alloc(0x200);
  stub.write('MZ', 0, 'latin1');
  stub.writeUInt32LE(0x80, 0x3c);
  stub.write('PE\0\0', 0x80, 'latin1');
  const path = join(dir, 'bf-patcher.exe');
  await writeFile(path, stub);
  return path;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'bf-desktop-'));
  const tools = resolveTools();
  patcherExe = existsSync(tools.patcherExe) ? tools.patcherExe : await peStub(root);
  if (tools.patcherBin && existsSync(tools.patcherBin)) patcherBin = tools.patcherBin;
  else {
    execFileSync('cargo', ['build', '-p', 'bf-patcher'], { cwd: SIDECARS, stdio: 'ignore' });
    patcherBin = join(SIDECARS, 'target/debug/bf-patcher');
  }
}, 900_000);
afterAll(() => rm(root, { recursive: true, force: true }));

type Res<T> = { ok: true; value: T } | { ok: false; error: BfError };

interface Harness {
  core: RealCore;
  events: PipelineEvent[];
  dir: string;
  /** Next folders the fake native dialog will return. */
  folders: (string | null)[];
  call<T>(channel: string, payload?: unknown): Promise<Res<T>>;
  value<T>(channel: string, payload?: unknown): Promise<T>;
  finished(jobId: string): Promise<Extract<PipelineEvent, { type: 'job.finished' }>>;
}

function setup(name: string, provider: MockProviderOptions = {}): Harness {
  const dir = join(root, name);
  const tools: Partial<PipelineTools> = { patcherExe, patcherBin };
  const mock = createMockProvider(provider);
  const { runtime, tools: resolved } = openAppRuntime({
    dataDir: dir,
    dbPath: name === 'privacy-regression' ? join(dir, 'test.db') : ':memory:',
    tools,
    providerFactory: (id) => (id === 'mock' ? mock : undefined),
  });
  const events: PipelineEvent[] = [];
  const folders: (string | null)[] = [];
  const core = new RealCore({
    runtime,
    tools: resolved,
    dataDir: dir,
    emit: (_e, p) => events.push(p),
    pickFolder: async () => folders.shift() ?? null,
    ai: new AiSettings({
      dataDir: dir,
      secrets: (() => {
        const m = new Map<string, string>();
        return { isAvailable: async () => true, get: async (k: string) => m.get(k), has: async (k: string) => m.has(k), set: async (k: string, v: string) => void m.set(k, v), delete: async (k: string) => void m.delete(k) };
      })(),
    }),
  });
  const dispatch = createRouter(core.handlers);
  const call = async <T>(channel: string, payload: unknown = {}): Promise<Res<T>> => (await dispatch(channel, payload)) as Res<T>;
  const value = async <T>(channel: string, payload?: unknown): Promise<T> => {
    const r = await call<T>(channel, payload);
    if (!r.ok) throw new Error(`${channel}: ${r.error.code} ${r.error.message}`);
    return r.value;
  };
  const finished = async (jobId: string) => {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const e = events.find((x): x is Extract<PipelineEvent, { type: 'job.finished' }> => x.type === 'job.finished' && x.jobId === jobId);
      if (e) return e;
      if (Date.now() > deadline) throw new Error(`timeout waiting for job ${jobId}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { core, events, dir, folders, call, value, finished };
}

async function openProject(h: Harness, gameDir = GAME): Promise<{ game: GameInstall; project: ProjectManifest }> {
  h.folders.push(gameDir);
  expect(await h.value<{ path: string }>('dialog.pickFolder', { title: 'game' })).toEqual({ path: gameDir });
  const game = await h.value<GameInstall>('library.addManual', { path: gameDir });
  const report = await h.value<CompatibilityReport>('project.inspect', { gameId: game.id });
  expect(report.adapterId).toBe('fixture-json');
  const project = await h.value<ProjectManifest>('project.create', {
    gameId: game.id,
    adapterId: report.adapterId,
    name: 'Fixture PT-BR',
    sourceLang: 'en',
    targetLang: 'pt-BR',
    providerChain: ['mock'],
  });
  return { game, project };
}

describe('stabilization regressions', () => {
  async function prepare(h: Harness, partial = false, gameDir = GAME) {
    const { game, project } = await openProject(h, gameDir);
    const projectId = project.id;
    const { jobId } = await h.value<{ jobId: string }>('job.start', {
      projectId, kind: 'translate', ...(partial ? { scope: { sampleSize: 1 } } : {}),
    });
    expect(await h.finished(jobId)).toMatchObject({ ok: true });
    const page = () => h.value<{ segments: SegmentView[] }>('segments.list', { projectId, limit: 3 });
    return { game, projectId, page };
  }

  it('persists both confirmed edits of concurrent requests', async () => {
    const h = setup('concurrent');
    try {
      const { projectId, page } = await prepare(h);
      const { segments } = await page();
      for (let i = 0; i < 100; i++) {
        const batch = segments.slice(0, 2).map((s, id) => ({ projectId, segmentId: s.id, target: 'change ' + i + '/' + id }));
        await Promise.all(batch.map(req => h.value('segments.update', req)));
        expect((await page()).segments.slice(0, 2).map(s => s.target)).toEqual(batch.map(s => s.target));
      }
    } finally { await h.core.dispose(); }
  }, 60_000);

  it('meters only an explicitly requested alternative and never replaces a manual target', async () => {
    const h = setup('manual-alternative');
    try {
      const { projectId, page } = await prepare(h);
      const s = (await page()).segments[0]!;
      const req = { projectId, segmentId: s.id };
      const callCount = async () => (await h.value<{ calls: number }>('project.usage', { projectId })).calls;
      const initial = await callCount();
      await h.value('segments.update', { ...req, target: s.source });
      const before = await page();
      expect(await h.value('validation.list', { projectId })).toMatchObject({
        inventory: { estimatedSegments: expect.any(Number) },
        groups: expect.arrayContaining([expect.objectContaining({ approvedCopies: 1, possibleCopies: 0 })]),
      });
      await h.value('segments.suggest', req);
      expect(await callCount()).toBe(initial);
      expect(await h.value('segments.suggest', { ...req, aiPreview: s.sourceHash })).toHaveProperty('target');
      expect(await callCount()).toBe(initial + 1);
      expect(await page()).toEqual(before);
      await h.value('project.usage', { projectId, limit: 1 });
      expect(await h.call('segments.suggest', { ...req, aiPreview: s.sourceHash }))
        .toMatchObject({ error: { code: 'BUDGET_EXCEEDED' } });
      expect(await callCount()).toBe(initial + 1);
    } finally { await h.core.dispose(); }
  });

  it('rejects simultaneous and stale edits to the same line', async () => {
    const h = setup('revisions');
    try {
      const { projectId, page } = await prepare(h);
      const seg = (await page()).segments[0]!;
      const req = { projectId, segmentId: seg.id, expectedTarget: seg.target, target: 'New caption' };
      const results = await Promise.all([h.call('segments.update', req), h.call('segments.update', { ...req, target: 'Alternate' })]);
      expect(results.filter(r => r.ok)).toHaveLength(1);
      expect(results.find(r => !r.ok)).toMatchObject({ error: { code: 'EDIT_CONFLICT' } });
      expect(await h.call('segments.update', req)).toMatchObject({ error: { code: 'EDIT_CONFLICT' } });
      expect(await h.call('segments.update', { ...req, expectedTarget: undefined, expectedSourceHash: 'f'.repeat(64) }))
        .toMatchObject({ error: { code: 'EDIT_CONFLICT' } });
    } finally { await h.core.dispose(); }
  });

  it('recovers from the verified mirror or a matching manifest while keeping damaged originals', async () => {
    const h = setup('recover-library');
    try {
      const { game, page } = await prepare(h);
      const before = await page();
      const file = join(h.dir, 'games.json');
      await writeFile(file, 'truncated');
      expect(await h.value('library.scan')).toMatchObject({ games: [game] });
      const damaged = (await readdir(h.dir)).find(file => file.endsWith('.damaged'))!;
      expect(await readFile(join(h.dir, damaged), 'utf8')).toBe('truncated');
      await writeFile(file, '{}');
      await rm(file + '.bak');
      expect(await h.value('library.scan', { recover: true })).toMatchObject({ games: [{ id: game.id, installDir: game.installDir }], recovery: { recovered: 1, unresolved: 0 } });
      expect(await page()).toEqual(before);
    } finally { await h.core.dispose(); }
  });

  it('denies a normal installer after a sample', async () => {
    const h = setup('partial');
    try {
      const { projectId } = await prepare(h, true);
      h.folders.push(h.dir);
      await h.value('dialog.pickFolder');
      expect(await h.call('installer.build', { projectId, outputDir: h.dir, title: 'Test', authors: ['QA'], license: 'CC-BY-4.0' }))
        .toMatchObject({ ok: false, error: { code: 'TRANSLATION_INCOMPLETE' } });
    } finally { await h.core.dispose(); }
  });

  it('never replaces a damaged library with an empty first run', async () => {
    const h = setup('corrupted');
    try {
      await mkdir(h.dir, { recursive: true });
      const file = join(h.dir, 'games.json');
      await writeFile(file, '[{"id":');
      expect(await h.call('library.scan')).toMatchObject({ ok: false });
      h.folders.push(GAME);
      await h.value('dialog.pickFolder');
      expect(await h.call('library.addManual', { path: GAME })).toMatchObject({ ok: false });
      expect(await readFile(file, 'utf8')).toBe('[{"id":');
    } finally { await h.core.dispose(); }
  });

  it('removes project-owned text including checkpoints and response cache', async () => {
    const h = setup('privacy-regression');
    try {
      const { game } = await prepare(h);
      await h.value('library.remove', { gameId: game.id, deleteProject: true });
    } finally { await h.core.dispose(); }
    const db = new DatabaseSync(join(h.dir, 'test.db'), { readOnly: true });
    try {
      for (const name of ['jobs', 'usage', 'cache', 'checkpoints']) {
        expect(db.prepare('SELECT COUNT(*) AS n FROM ' + name).get()?.['n'], name).toBe(0);
      }
    } finally { db.close(); }
  });

  it.each([
    ['EasyAntiCheat', 'PROTECTED_ANTICHEAT'],
    ['main.pak.sig', 'PROTECTED_SIGNED'],
    ['dialogue.int.enc', 'PROTECTED_ENCRYPTED'],
  ])('rechecks %s added after inspection before apply', async (marker, code) => {
    const h = setup('protection-' + code);
    const path = join(root, 'synthetic-protected-' + code);
    try {
      await cp(GAME, path, { recursive: true });
      const { projectId } = await prepare(h, false, path);
      const nested = join(path, 'Game', 'Content', 'DLC', 'Campaign', 'Resources');
      await mkdir(nested, { recursive: true });
      if (marker === 'EasyAntiCheat') await mkdir(join(nested, marker));
      else await writeFile(join(nested, marker), 'opaque');
      const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId, kind: 'apply' });
      expect(await h.finished(jobId)).toMatchObject({ ok: false, error: { code } });
    } finally { await h.core.dispose(); }
  });
});

describe('translation planning and portable backup', () => {
  it('expands Japanese text without changing RPG Maker substitutions', () => {
    const input = {
      id: 'rpgmaker:sample', source: '名前表示\\N[1]開始%1', tokenProfile: 'rpgmaker' as const,
      context: { file: 'data/System.json' }, sourceHash: '0'.repeat(64), target: '',
      protectedTokens: ['\\N[1]', '%1'], status: 'untranslated' as const,
    };
    const output = pseudolocalize(input);
    expect(output).toBe('~ 名前表表示\\N[1]開始始%1 ~');
  });

  it('builds a synthetic test installer from a project without overwriting its files', async () => {
    const h = setup('test-patch');
    try {
      const { project } = await openProject(h);
      const [folder] = await readdir(join(h.dir, 'projects'));
      const path = join(h.dir, 'projects', folder!, 'babelforge.project.json');
      const before = await readFile(path);
      h.folders.push(h.dir);
      await h.value('dialog.pickFolder');
      const built = await h.value<{ installerPath: string; segments: number; total: number }>(
        'installer.testPatch', { projectId: project.id, outputDir: h.dir, category: 'menu' },
      );
      expect(built.installerPath).toContain('Babelforge-TEST-');
      expect(built.segments).toBeGreaterThan(0);
      expect(built.segments).toBe(built.total);
      expect((await readFile(built.installerPath)).subarray(0, 2).toString()).toBe('MZ');
      expect(await readFile(path)).toEqual(before);
      expect(await h.value('segments.list', { projectId: project.id })).toMatchObject({ total: 0 });
    } finally { await h.core.dispose(); }
  }, 30_000);

  it('plans a menu sample, saves a project backup and previews import without replacing reviewed text', async () => {
    const h = setup('planning-and-backup');
    const receiver = setup('backup-receiver');
    try {
      const { project } = await openProject(h);
      const projectId = project.id;
      const scope = { category: 'menu', sampleSize: 1, tokenBudget: 20_000 };
      expect(await h.value('project.plan', { projectId, scope })).toMatchObject({ selected: 1, categories: expect.arrayContaining(['menu']) });
      const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId, kind: 'translate', scope });
      expect((await h.finished(jobId)).ok).toBe(true);
      const { segments } = await h.value<{ segments: SegmentView[] }>('segments.list', { projectId, status: 'translated' });
      expect(segments).toHaveLength(1);
      expect(segments[0]?.category).toBe('menu');

      const glossary = [{ term: 'waystone', translation: 'marco', caseSensitive: false, kind: 'item' }];
      await h.value('glossary.save', { projectId, entries: glossary });
      await mkdir(h.dir, { recursive: true });
      h.folders.push(h.dir);
      await h.value('dialog.pickFolder');
      const { path } = await h.value<{ path: string }>('project.export', { projectId, outputDir: h.dir, format: 'backup' });
      const backup = JSON.parse(await readFile(path, 'utf8'));
      expect(backup.entries[0]).toMatchObject({ id: segments[0]?.id });
      expect(Object.keys(backup.entries[0])).not.toContain('source');
      const restored = (await openProject(receiver)).project;
      expect(restored.id).not.toBe(projectId);
      expect(await receiver.value('project.import', { projectId: restored.id, document: backup, apply: true }))
        .toMatchObject({ applicable: 1, conflicts: 0, glossaryAdded: 1 });
      const received = await receiver.value<{ segments: SegmentView[] }>('segments.list', {
        projectId: restored.id, status: 'translated',
      });
      expect(received.segments).toMatchObject([{ id: segments[0]?.id, target: segments[0]?.target }]);
      expect(await receiver.value('glossary.list', { projectId: restored.id })).toMatchObject({ glossary });
      const { path: xml } = await h.value<{ path: string }>('project.export', { projectId, outputDir: h.dir, format: 'review' });
      expect(await readFile(xml, 'utf8')).toContain('version="2.1"');

      await h.value('segments.update', { projectId, segmentId: segments[0]?.id, target: 'Revisado manualmente' });
      expect(await h.value('project.import', { projectId, document: backup })).toMatchObject({ conflicts: 1, applicable: 0 });
      expect(await h.value('project.import', { projectId, document: backup, apply: true })).toMatchObject({ conflicts: 1, applicable: 0 });
    } finally { await Promise.all([h.core.dispose(), receiver.core.dispose()]); }
  });
});

describe('installed translations and issue reports', () => {
  it('updates and safely restores a copy of the game using the original backups', async () => {
    const h = setup('installed-translation');
    try {
      const gameDir = join(h.dir, 'game-copy');
      await cp(GAME, gameDir, { recursive: true });
      const { game, project } = await openProject(h, gameDir);
      const projectId = project.id;
      const request = { gameId: game.id, patchId: projectId };
      const run = async (kind: string) => {
        const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId, kind });
        expect(await h.finished(jobId)).toMatchObject({ ok: true });
      };
      await run('translate');
      await run('apply');
      await run('build');

      const [folder] = await readdir(join(h.dir, 'projects'));
      const info = JSON.parse(await readFile(join(h.dir, 'projects', folder!, '.babelforge', 'patch.json'), 'utf8')) as { patchFile: string };
      const originalPatch = await readPatchPackage(info.patchFile);
      const payload = join(h.dir, 'initial-payload');
      await extractPatchPackage(originalPatch, payload);
      const initial = await runPatcher(patcherBin, ['apply', '--manifest', join(payload, 'manifest.json'),
        '--game', gameDir, '--payload', payload], 30_000);
      expect(initial.code, initial.stdout).toBe(0);
      const status = await h.value<TranslationInstallState>('library.translationStatus', { gameId: game.id, verify: true });
      expect(status.installed).toMatchObject([{ patchId: projectId, canUpdate: true, integrity: 'verified' }]);

      const { segments } = await h.value<{ segments: SegmentView[] }>('segments.list', { projectId });
      const candidate = segments.find((item) => /^[A-Za-z ]{3,30}$/.test(item.source))!;
      expect(candidate).toBeTruthy();
      const replacement = 'Revisão da biblioteca';
      await h.value('segments.update', { projectId, segmentId: candidate.id, target: replacement });
      const updated = await h.value<TranslationInstallState>('library.updateTranslation', request);
      expect(updated.installed).toMatchObject([{ patchId: projectId, revision: expect.stringMatching(/^[a-f0-9]{64}$/u) }]);
      expect(updated.installed[0]?.revision).not.toBe(status.installed[0]?.revision);
      const installedFile = join(gameDir, candidate.file);
      const revisedFile = await readFile(installedFile, 'utf8');
      expect(revisedFile).toContain(replacement);

      const other = originalPatch.manifest.operations.find((operation) => operation.path !== candidate.file)!;
      const otherFile = join(gameDir, other.path);
      const otherPatched = await readFile(otherFile);
      await writeFile(installedFile, 'fixture changed outside Babelforge', 'utf8');
      expect(await h.call('library.restoreTranslation', request)).toMatchObject({ ok: false, error: { code: 'PATCH_CONFLICT' } });
      expect(await readFile(otherFile)).toEqual(otherPatched);
      expect(await readFile(installedFile, 'utf8')).toBe('fixture changed outside Babelforge');
      const mismatch = await h.value<TranslationInstallState>('library.translationStatus', { gameId: game.id, verify: true });
      expect(mismatch.installed[0]).toMatchObject({ integrity: 'changed',
        conflicts: [{ path: candidate.file, kind: 'installed-hash',
          expected: createHash('sha256').update(revisedFile).digest('hex'),
          actual: createHash('sha256').update('fixture changed outside Babelforge').digest('hex') }],
      });

      await writeFile(installedFile, revisedFile);
      const stateDir = join(gameDir, '.babelforge');
      const receipt = JSON.parse(await readFile(join(stateDir, 'receipts', projectId, 'install-receipt.json'), 'utf8')) as {
        files: { backup: string | null }[];
      };
      const backup = join(stateDir, 'backup', projectId, receipt.files.find((file) => file.backup)!.backup!);
      const originalBackup = await readFile(backup);
      await writeFile(backup, 'corrupted test backup', 'utf8');
      expect((await h.value<TranslationInstallState>('library.translationStatus', { gameId: game.id, verify: true })).installed)
        .toMatchObject([{ integrity: 'unavailable', conflicts: [{ kind: 'backup-hash',
          expected: createHash('sha256').update(originalBackup).digest('hex'),
          actual: createHash('sha256').update('corrupted test backup').digest('hex'),
        }] }]);
      expect(await h.call('library.restoreTranslation', request)).toMatchObject({ ok: false, error: { code: 'PATCH_CONFLICT' } });
      expect(await readFile(installedFile, 'utf8')).toBe(revisedFile);
      expect(await readFile(otherFile)).toEqual(otherPatched);
      await writeFile(backup, originalBackup);

      const restored = await h.value<TranslationInstallState>('library.restoreTranslation', request);
      expect(restored.installed).toEqual([]);
      for (const operation of originalPatch.manifest.operations) {
        expect(await readFile(join(gameDir, operation.path))).toEqual(await readFile(join(GAME, operation.path)));
      }
      const saved = await h.value<{ segments: SegmentView[] }>('segments.list', { projectId, search: replacement });
      expect(saved.segments).toMatchObject([{ id: candidate.id, target: replacement }]);
    } finally { await h.core.dispose(); }
  }, 30_000);

  it('locates a reported segment exactly and flags an old source hash', async () => {
    const h = setup('translation-report');
    try {
      const { project } = await openProject(h);
      const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId: project.id, kind: 'translate' });
      expect((await h.finished(jobId)).ok).toBe(true);
      const { segments } = await h.value<{ segments: SegmentView[] }>('segments.list', { projectId: project.id });
      const segment = segments[0]!;
      expect(segment.sourceHash).toMatch(/^[a-f0-9]{64}$/u);
      const report = { patchId: project.id, segmentId: segment.id, sourceHash: segment.sourceHash };
      expect(await h.value('report.locate', report)).toMatchObject({ match: 'exact', segmentId: segment.id });
      expect(await h.value('report.locate', { ...report, sourceHash: '0'.repeat(64) }))
        .toMatchObject({ match: 'changed', segmentId: segment.id });
      expect(await h.value('report.locate', { patchId: project.id, query: 'no such phrase a0' }))
        .toMatchObject({ match: 'not-found', query: 'no such phrase a0' });
      expect(await h.value('report.locate', { patchId: project.id, query: segment.source }))
        .toMatchObject({ match: 'exact', segmentId: segment.id });
    } finally { await h.core.dispose(); }
  });
});

const stageNames = (events: PipelineEvent[], jobId: string): string[] =>
  events.filter((e) => e.type === 'stage.done' && e.jobId === jobId).map((e) => (e as { stage: string }).stage);

describe('router + RealCore: fixture -> installer .exe (mock provider)', () => {
  it('addManual -> inspect -> create -> jobs -> segments -> installer.build', async () => {
    const h = setup('full');
    try {
      const { game, project } = await openProject(h);
      expect(project.name).toBe('Fixture PT-BR');
      expect((await h.value<{ games: GameInstall[] }>('library.scan')).games.map((g) => g.id)).toContain(game.id);
      expect(await h.value<ProjectManifest>('project.open', { projectId: project.id })).toMatchObject({ id: project.id });

      const run = async (kind: string): Promise<string> => {
        const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId: project.id, kind });
        const end = await h.finished(jobId);
        expect(end.ok, `${kind}: ${JSON.stringify(end.error)}`).toBe(true);
        return jobId;
      };

      const translate = await run('translate');
      expect(stageNames(h.events, translate)).toEqual(['extract', 'translate', 'review', 'validate']);
      const seq = h.events.filter((e) => e.jobId === translate).map((e) => e.type);
      expect(seq[0]).toBe('job.started');
      expect(seq).toContain('stage.start');
      expect(seq).toContain('batch.done');
      expect(seq.at(-1)).toBe('job.finished');

      const page = await h.value<{ total: number; segments: SegmentView[]; counts: Record<string, number> }>('segments.list', {
        projectId: project.id,
        limit: 3,
      });
      expect(page.total).toBeGreaterThan(0);
      expect(page.segments.length).toBeLessThanOrEqual(3);
      expect(page.segments.every((s) => s.target.startsWith('[pt-BR] '))).toBe(true);
      expect(Object.values(page.counts).reduce((a, b) => a + b, 0)).toBe(page.total);

      const second = await h.value<{ segments: SegmentView[] }>('segments.list', { projectId: project.id, offset: 1, limit: 1 });
      expect(second.segments[0]?.id).toBe(page.segments[1]?.id);
      const found = await h.value<{ total: number }>('segments.list', { projectId: project.id, search: page.segments[0]?.source.slice(0, 6) });
      expect(found.total).toBeGreaterThan(0);
      expect((await h.value<{ total: number }>('segments.list', { projectId: project.id, status: 'blocked' })).total).toBe(0);

      const first = page.segments[0] as SegmentView;
      const edited = await h.value<{ segment: SegmentView; issues: ValidationIssue[] }>('segments.update', {
        projectId: project.id,
        segmentId: first.id,
        target: '',
      });
      expect(edited.segment.status).toBe('draft');
      expect(edited.issues.some((i) => i.rule === 'empty-target')).toBe(true);
      const fixed = await h.value<{ segment: SegmentView; issues: ValidationIssue[] }>('segments.update', {
        projectId: project.id,
        segmentId: first.id,
        target: first.target,
      });
      expect(fixed.segment).toMatchObject({ status: 'reviewed', target: first.target });
      expect(fixed.issues).toEqual([]);
      const reread = await h.value<{ segments: SegmentView[] }>('segments.list', { projectId: project.id, limit: 1, status: 'reviewed' });
      expect(reread.segments[0]?.id).toBe(first.id);
      expect((await h.value<{ issues: ValidationIssue[] }>('validation.list', { projectId: project.id })).issues).toEqual([]);

      await run('validate');
      await run('apply');
      const build = await run('build');
      expect(stageNames(h.events, build)).toEqual(['build', 'patch']);

      const outDir = join(root, 'full-out');
      const denied = await h.call('installer.build', { projectId: project.id, outputDir: outDir, title: 'T', authors: ['A'], license: 'CC-BY-4.0' });
      expect(denied.ok).toBe(false);
      h.folders.push(root);
      await h.value('dialog.pickFolder', {});
      const built = await h.value<{ installerPath: string; sha256: string; releasePath: string; metadataPath: string }>('installer.build', {
        projectId: project.id,
        outputDir: outDir,
        title: 'Fixture PT-BR installer',
        authors: ['Rafa', 'Fulano'],
        license: 'CC-BY-SA-4.0',
      });
      expect(built.installerPath.startsWith(outDir)).toBe(true);
      expect((await readFile(built.installerPath)).toString('latin1', 0, 2)).toBe('MZ');
      expect(built.sha256).toMatch(/^[a-f0-9]{64}$/);
      const attachment = await readFile(built.releasePath, 'utf8');
      const metadata = JSON.parse(await readFile(built.metadataPath, 'utf8'));
      expect(metadata.generator).toMatchObject({ name: 'babelforge', version: expect.stringMatching(/^0\.2\.0/) });
      expect(attachment).toContain('SHA-256 ' + built.sha256);
      expect(metadata).toMatchObject({
        patchId: project.id, language: { source: 'en', target: 'pt-BR' }, installer: { sha256: built.sha256 },
        game: { compatibleBuilds: [{ anchorFile: 'FixtureGame.exe' }] },
        changes: { added: expect.arrayContaining(['data/text/ui.json']), changed: [], removed: [] },
      });
      const manifest = await h.value<ProjectManifest>('project.open', { projectId: project.id });
      expect(manifest.credits).toEqual({ authors: ['Rafa', 'Fulano'], translationLicense: 'CC-BY-SA-4.0' });
    } finally {
      await h.core.dispose();
    }
  }, 180_000);

  it('cancels a job through its AbortController', async () => {
    const h = setup('cancel');
    try {
      const { project } = await openProject(h);
      const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId: project.id, kind: 'translate' });
      expect(await h.value('job.cancel', { jobId })).toEqual({ cancelled: true });
      const end = await h.finished(jobId);
      expect(end.ok).toBe(false);
      expect(end.error?.code).toBe('CANCELLED');
      expect(end.error?.hint).toBeUndefined();
      expect(await h.value('job.cancel', { jobId })).toEqual({ cancelled: false });
    } finally {
      await h.core.dispose();
    }
  });

  it('pauses (cancelled event with the paused hint) and resumes the same job', async () => {
    const h = setup('pause');
    try {
      const { project } = await openProject(h);
      const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId: project.id, kind: 'translate' });
      expect(await h.value('job.pause', { jobId })).toEqual({ paused: true });
      const paused = await h.finished(jobId);
      expect(paused.error).toMatchObject({ code: 'CANCELLED', hint: 'paused' });

      h.events.length = 0;
      expect(await h.value('job.resume', { jobId })).toEqual({ resumed: true });
      const done = await h.finished(jobId);
      expect(done.ok).toBe(true);
      expect((await h.value<{ total: number }>('segments.list', { projectId: project.id })).total).toBeGreaterThan(0);
      expect(await h.value('job.resume', { jobId })).toEqual({ resumed: false });
    } finally {
      await h.core.dispose();
    }
  });

  it('refuses a second job on the same project while one is running', async () => {
    const h = setup('busy');
    try {
      const { project } = await openProject(h);
      const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId: project.id, kind: 'translate' });
      const second = await h.call('job.start', { projectId: project.id, kind: 'validate' });
      expect(second.ok).toBe(false);
      await h.finished(jobId);
    } finally {
      await h.core.dispose();
    }
  });
});

describe('router + RealCore: glossary and project settings (T-052/T-053)', () => {
  it('suggests, accepts and saves the glossary; the editor page shows the glossary warning', async () => {
    const h = setup('glossary');
    try {
      const { project } = await openProject(h);
      const projectId = project.id;
      const sug = await h.value<{ candidates: number; suggestions: { term: string }[] }>('glossary.suggest', { projectId, providerId: 'mock' });
      expect(sug.candidates).toBeGreaterThan(0);
      expect(await h.value<{ glossary: unknown[] }>('glossary.list', { projectId })).toMatchObject({ glossary: [], suggestedBy: 'mock' });
      const acc = await h.value<{ added: { term: string }[] }>('glossary.accept', { projectId, terms: ['writ'] });
      expect(acc.added.map((e) => e.term)).toEqual(['writ']);

      const settings = await h.value<ProjectManifest>('project.updateSettings', { projectId, styleGuide: 'Trate o jogador por você, sem marcar gênero.' });
      expect(settings.translation.styleGuide).toContain('sem marcar gênero');
      const cleared = await h.value<ProjectManifest>('project.updateSettings', { projectId, reviewer: 'mock' });
      expect(cleared.translation.reviewer).toBe('mock');
      expect((await h.value<ProjectManifest>('project.updateSettings', { projectId, reviewer: null })).translation.reviewer).toBeUndefined();

      const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId, kind: 'translate' });
      expect((await h.finished(jobId)).ok).toBe(true);
      const page = await h.value<{ segments: SegmentView[] }>('segments.list', { projectId, search: 'writ', offset: 0, limit: 50 });
      expect(page.segments.length).toBeGreaterThan(0);
      expect(page.segments.flatMap((s) => s.issues ?? [])).toContainEqual(expect.objectContaining({ rule: 'glossary', severity: 'warning' }));

      const saved = await h.call('glossary.save', { projectId, entries: [{ term: 'x', caseSensitive: false, kind: 'other' }, { term: 'X', caseSensitive: false, kind: 'other' }] });
      expect(saved).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    } finally {
      await h.core.dispose();
    }
  });
});

/** sha256 of every file under dir (relative path -> hash), to prove a folder was not touched. */
async function treeHash(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const full = join(e.parentPath, e.name);
    out[full.slice(dir.length)] = createHash('sha256').update(await readFile(full)).digest('hex');
  }
  return out;
}

describe('library.remove / removePreview / restore', () => {
  it('forgets the game without touching its folder; keeping the project allows undo and re-adding', async () => {
    const h = setup('remove-keep');
    try {
      const before = await treeHash(GAME);
      const { game, project } = await openProject(h);
      const preview = await h.value<GameRemovalInfo>('library.removePreview', { gameId: game.id });
      expect(preview).toEqual({ gameId: game.id, title: game.title, hasProject: true, projectName: 'Fixture PT-BR', projectId: project.id, patchInstalled: false, jobRunning: false });

      expect(await h.value('library.remove', { gameId: game.id })).toEqual({ projectDeleted: false, canRestore: true });
      expect((await h.value<{ games: GameInstall[] }>('library.scan')).games).toEqual([]);
      expect(await h.call('project.inspect', { gameId: game.id })).toMatchObject({ ok: false, error: { code: 'GAME_NOT_FOUND' } });
      expect(await treeHash(GAME)).toEqual(before);

      // desfazer
      expect(await h.value<GameInstall>('library.restore', { gameId: game.id })).toMatchObject({ id: game.id });
      expect((await h.value<{ games: GameInstall[] }>('library.scan')).games.map((g) => g.id)).toEqual([game.id]);
      expect(await h.call('library.restore', { gameId: game.id })).toMatchObject({ ok: false, error: { code: 'GAME_NOT_FOUND' } });

      // remover de novo e readicionar a pasta: o projeto volta
      await h.value('library.remove', { gameId: game.id });
      h.folders.push(GAME);
      await h.value('dialog.pickFolder', {});
      const again = await h.value<GameInstall>('library.addManual', { path: GAME });
      expect(again.id).toBe(game.id);
      expect(await h.value<ProjectManifest>('project.open', { projectId: project.id })).toMatchObject({ id: project.id, name: 'Fixture PT-BR' });
      expect(await treeHash(GAME)).toEqual(before);
    } finally {
      await h.core.dispose();
    }
  }, 60_000);

  it('preserves the saved language and translator when reopening a project', async () => {
    const h = setup('reopen-settings');
    try {
      const { game, project } = await openProject(h);
      const request = {
        gameId: game.id, adapterId: project.adapterId, name: 'Replacement',
        sourceLang: project.languages.source, targetLang: project.languages.target, providerChain: ['codex'],
      };
      const reopened = await h.value<ProjectManifest>('project.create', request);
      expect(reopened).toEqual(project);
      expect(await h.call('project.create', { ...request, targetLang: 'es' }))
        .toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    } finally {
      await h.core.dispose();
    }
  });

  it('deleteProject wipes only the app workspace and disables undo', async () => {
    const h = setup('remove-delete');
    try {
      const before = await treeHash(GAME);
      const { game, project } = await openProject(h);
      expect(await h.value('library.remove', { gameId: game.id, deleteProject: true })).toEqual({ projectDeleted: true, canRestore: false });
      expect(await readdir(join(h.dir, 'projects'))).toEqual([]);
      expect(await h.call('project.open', { projectId: project.id })).toMatchObject({ ok: false, error: { code: 'WORKSPACE_MISSING' } });
      expect(await h.call('library.restore', { gameId: game.id })).toMatchObject({ ok: false, error: { code: 'GAME_NOT_FOUND' } });
      expect(await treeHash(GAME)).toEqual(before);
    } finally {
      await h.core.dispose();
    }
  }, 60_000);

  it('refuses while a job runs and reports an installed patch', async () => {
    const h = setup('remove-busy');
    const copy = join(h.dir, 'game-copy');
    try {
      await cp(GAME, copy, { recursive: true });
      await mkdir(join(copy, '.babelforge', 'receipts', 'p1'), { recursive: true });
      await writeFile(join(copy, '.babelforge', 'receipts', 'p1', 'install-receipt.json'), '{}');
      h.folders.push(copy);
      await h.value('dialog.pickFolder', {});
      const game = await h.value<GameInstall>('library.addManual', { path: copy });
      expect((await h.value<GameRemovalInfo>('library.removePreview', { gameId: game.id })).patchInstalled).toBe(true);

      const { project } = await (async () => {
        const report = await h.value<CompatibilityReport>('project.inspect', { gameId: game.id });
        const p = await h.value<ProjectManifest>('project.create', {
          gameId: game.id, adapterId: report.adapterId, name: 'Copy', sourceLang: 'en', targetLang: 'pt-BR', providerChain: ['mock'],
        });
        return { project: p };
      })();
      const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId: project.id, kind: 'translate' });
      expect((await h.value<GameRemovalInfo>('library.removePreview', { gameId: game.id })).jobRunning).toBe(true);
      expect(await h.call('library.remove', { gameId: game.id, deleteProject: true })).toMatchObject({ ok: false, error: { code: 'JOB_ALREADY_RUNNING' } });
      await h.value('job.cancel', { jobId });
      await h.finished(jobId);
      expect((await h.value<{ games: GameInstall[] }>('library.scan')).games.map((g) => g.id)).toEqual([game.id]);
      expect(await h.value('library.remove', { gameId: game.id })).toEqual({ projectDeleted: false, canRestore: true });
      // o recibo (patch instalado) continua lá: remover da lista não desinstala
      expect(await readdir(join(copy, '.babelforge', 'receipts'))).toEqual(['p1']);
    } finally {
      await h.core.dispose();
    }
  }, 60_000);

  it('rejects bad input and unknown games', async () => {
    const h = setup('remove-invalid');
    try {
      expect(await h.call('library.removePreview', { gameId: 'manual:nope' })).toMatchObject({ ok: false, error: { code: 'GAME_NOT_FOUND' } });
      expect(await h.call('library.remove', { gameId: 'manual:nope' })).toMatchObject({ ok: false, error: { code: 'GAME_NOT_FOUND' } });
      expect(await h.call('library.restore', { gameId: 'manual:nope' })).toMatchObject({ ok: false, error: { code: 'GAME_NOT_FOUND' } });
      for (const payload of [{ gameId: 'manual:x', deleteProject: 'yes' }, { gameId: 'not-an-id' }, {}]) {
        expect(await h.call('library.remove', payload)).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      }
    } finally {
      await h.core.dispose();
    }
  });
});

describe('settings.ai + project translator', () => {
  it('saves the AI choice without echoing the key and switches a project translator', async () => {
    const h = setup('ai-settings');
    try {
      expect((await h.value<{ defaultProvider: string | null }>('settings.ai.get')).defaultProvider).toBeNull();
      const saved = await h.value<Record<string, unknown>>('settings.ai.save', {
        endpoint: { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b', apiKey: 'sk-should-not-leak' },
        defaultProvider: 'claude-code',
      });
      expect(JSON.stringify(saved)).not.toContain('sk-should-not-leak');
      expect(saved).toMatchObject({ defaultProvider: 'claude-code', endpoint: { model: 'qwen2.5:7b', hasApiKey: true, local: true } });

      const { project } = await openProject(h);
      const updated = await h.value<ProjectManifest>('project.updateSettings', { projectId: project.id, translator: 'codex' });
      expect(updated.translation.providerChain).toEqual(['codex']);

      for (const payload of [
        { endpoint: { baseUrl: 'file:///etc/passwd', model: 'm' } },
        { endpoint: { baseUrl: 'http://x/v1', model: '' } },
        { defaultProvider: 'Not Valid!' },
      ]) {
        expect(await h.call('settings.ai.save', payload)).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      }
      expect(await h.call('settings.ai.save', { endpoint: null, defaultProvider: 'openai-compatible' })).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      expect(await h.call('provider.models', { baseUrl: 'ftp://x' })).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    } finally {
      await h.core.dispose();
    }
  }, 60_000);
});

describe('errors leave as BfError with a code', () => {
  it('provider failure surfaces as the provider error code on job.finished and stage.error', async () => {
    const h = setup('provider-fail', { failOnBatch: 1 });
    try {
      const { project } = await openProject(h);
      const { jobId } = await h.value<{ jobId: string }>('job.start', { projectId: project.id, kind: 'translate' });
      const end = await h.finished(jobId);
      expect(end.ok).toBe(false);
      expect(end.error?.code).toBe('PROVIDER_UNAVAILABLE');
      const stageError = h.events.find((e) => e.type === 'stage.error' && e.jobId === jobId);
      expect(stageError).toMatchObject({ stage: 'translate', error: { code: 'PROVIDER_UNAVAILABLE' } });
    } finally {
      await h.core.dispose();
    }
  });

  it('unknown ids and unapproved paths come back as coded errors', async () => {
    const h = setup('coded');
    try {
      expect(await h.call('project.inspect', { gameId: 'steam:42' })).toMatchObject({ ok: false, error: { code: 'GAME_NOT_FOUND' } });
      expect(await h.call('job.start', { projectId: 'nope', kind: 'translate' })).toMatchObject({ ok: false, error: { code: 'WORKSPACE_MISSING' } });
      expect(await h.call('job.resume', { jobId: 'nope' })).toMatchObject({ ok: false, error: { code: 'WORKSPACE_MISSING' } });
      expect(await h.call('segments.list', { projectId: 'nope' })).toMatchObject({ ok: false, error: { code: 'WORKSPACE_MISSING' } });
      expect(await h.call('library.addManual', { path: GAME })).toMatchObject({ ok: false, error: { code: 'PATH_NOT_APPROVED' } });
      expect(await h.call('library.addManual', { path: 'relative/dir' })).toMatchObject({ ok: false, error: { code: 'PATH_NOT_APPROVED' } });
      expect(await h.value('dialog.pickFolder', {})).toEqual({ path: null });
      expect(await h.value('job.cancel', { jobId: 'nope' })).toEqual({ cancelled: false });
    } finally {
      await h.core.dispose();
    }
  });

  it('rejects invalid input on the new channels before reaching the core', async () => {
    const h = setup('invalid');
    try {
      const bad: [string, unknown][] = [
        ['segments.list', { projectId: 'p', limit: 100_000 }],
        ['segments.list', { projectId: 'p', offset: -1 }],
        ['segments.list', { projectId: 'p', status: 'done' }],
        ['segments.list', { projectId: 'p', search: 'x'.repeat(201) }],
        ['segments.update', { projectId: 'p', segmentId: 's' }],
        ['segments.update', { projectId: 'p', segmentId: 's', target: 42 }],
        ['job.pause', {}],
        ['job.resume', { jobId: '' }],
        ['dialog.pickFolder', { title: 7 }],
        ['installer.build', { projectId: 'p', outputDir: '/o' }],
        ['installer.build', { projectId: 'p', outputDir: '/o', title: 'T', authors: [], license: 'CC-BY-4.0' }],
        ['installer.build', { projectId: 'p', outputDir: '/o', title: 'T', authors: ['A'], license: 'not a license!' }],
      ];
      for (const [channel, payload] of bad) {
        expect(await h.call(channel, payload), `${channel} ${JSON.stringify(payload)}`).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      }
    } finally {
      await h.core.dispose();
    }
  });
});

describe('RealCore provider.status', () => {
  const fakeProvider = (health: Awaited<ReturnType<TranslationProvider['healthCheck']>> | 'hang'): TranslationProvider => ({
    ...createMockProvider(),
    healthCheck: (signal) =>
      health === 'hang'
        ? new Promise((resolve) => signal?.addEventListener('abort', () => resolve({ ok: false, error: { code: 'CANCELLED', message: 'aborted' } })))
        : Promise.resolve(health),
  });
  const providers: Record<string, TranslationProvider> = {
    ready: fakeProvider({ ok: true, value: { latencyMs: 1, model: 'qwen', modelAvailable: true } }),
    missing: fakeProvider({ ok: true, value: { latencyMs: 1, model: 'qwen', modelAvailable: false } }),
    down: fakeProvider({ ok: false, error: { code: 'PROVIDER_UNAVAILABLE', message: 'ECONNREFUSED http://secret-host' } }),
    hang: fakeProvider('hang'),
  };
  const core = new RealCore({
    runtime: { pipeline: {} as Runtime['pipeline'], providers: (id) => providers[id], close: () => undefined },
    tools: resolveTools(),
    dataDir: tmpdir(),
    pickFolder: async () => null,
    providerStatusTimeoutMs: 50,
  });
  const dispatch = createRouter(core.handlers);
  const status = async (providerId: string) => (await dispatch('provider.status', { providerId })) as { ok: true; value: unknown };

  it('maps health checks to UI states without leaking provider details', async () => {
    expect(await status('ready')).toEqual({ ok: true, value: { providerId: 'ready', model: 'qwen', status: 'ready' } });
    expect(await status('missing')).toEqual({ ok: true, value: { providerId: 'missing', model: 'qwen', status: 'model_missing' } });
    expect(await status('down')).toEqual({ ok: true, value: { providerId: 'down', status: 'unreachable' } });
    expect(await status('nope')).toEqual({ ok: true, value: { providerId: 'nope', status: 'unconfigured' } });
  });

  it('times out a provider that never answers', async () => {
    expect(await status('hang')).toEqual({ ok: true, value: { providerId: 'hang', status: 'unreachable' } });
  });
});

it.each(['codex', 'claude-code'])('creates a portable project with adapter defaults for %s', async provider => {
  const h = setup('automatic-' + provider);
  try {
    const gameDir = join(h.dir, 'Jogos ç', 'Aurora');
    const bin = join(gameDir, 'Binaries', 'Win64');
    const loc = join(gameDir, 'AuroraGame', 'Localization', 'INT');
    await mkdir(bin, { recursive: true });
    await mkdir(loc, { recursive: true });
    await writeFile(join(bin, 'Aurora.exe'), 'synthetic');
    await writeFile(join(loc, 'Menu.int'), '[Main]\nStart=New game');
    h.folders.push(gameDir);
    await h.value('dialog.pickFolder');
    const game = await h.value<GameInstall>('library.addManual', { path: gameDir });
    const report = await h.value<CompatibilityReport>('project.inspect', { gameId: game.id });
    expect(report).toMatchObject({ adapterId: 'unreal-legacy', estimatedSegments: 1 });
    const request = {
      gameId: game.id, adapterId: report.adapterId, name: 'Aurora', sourceLang: 'en', targetLang: 'es',
      providerChain: [provider],
    };
    const project = await h.value<ProjectManifest>('project.create', request);
    expect(project.translation).toMatchObject({ providerChain: [provider], batchSize: 80 });
    expect(project.translation.styleGuide).toContain('placeholders');
    expect(project.translation.styleGuide).not.toMatch(/bioshock|pt-BR|Aurora/i);
    expect((await h.value<ProjectManifest>('project.create', request)).id).toBe(project.id);
  } finally {
    await h.core.dispose();
  }
});

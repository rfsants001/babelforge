import { IpcChannels } from '@babelforge/contracts';
import { describe, expect, it, vi } from 'vitest';
import { MockCoreService } from '../src/main/ipc/mock-core.js';
import { UnknownChannelError, createRouter } from '../src/main/ipc/router.js';

const validRequests: Record<string, unknown> = {
  'library.scan': {},
  'library.translationStatus': { gameId: 'steam:1000001', verify: true },
  'library.updateTranslation': { gameId: 'steam:1000001', patchId: '01JZ0000000000000000000000' },
  'library.restoreTranslation': { gameId: 'steam:1000001', patchId: '01JZ0000000000000000000000' },
  'report.locate': { patchId: '01JZ0000000000000000000000', query: 'A test line' },
  'library.addManual': { path: '/x/y' },
  'library.removePreview': { gameId: 'steam:1000001' },
  'library.remove': { gameId: 'steam:1000001', deleteProject: false },
  'library.restore': { gameId: 'steam:1000001' },
  'settings.ai.get': {},
  'settings.ai.save': { endpoint: { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' }, defaultProvider: 'openai-compatible' },
  'provider.models': {},
  'project.inspect': { gameId: 'steam:1' },
  'project.create': {
    gameId: 'steam:1', adapterId: 'fixture-json', name: 'n', sourceLang: 'en', targetLang: 'pt-BR', providerChain: ['ollama'],
  },
  'project.open': { projectId: 'p' },
  'project.usage': { projectId: 'p' },
  'project.plan': { projectId: 'p' },
  'project.refresh': { projectId: 'p' },
  'project.export': { projectId: 'p', outputDir: '/out', format: 'backup' },
  'project.import': {
    projectId: 'p', document: {
      version: 1, format: 'backup', adapterId: 'fixture-json', build: 'a'.repeat(64),
      sourceLang: 'en', targetLang: 'pt-BR', entries: [],
    },
  },
  'job.start': { projectId: 'p', kind: 'translate' },
  'job.cancel': { jobId: 'job-1' },
  'job.pause': { jobId: 'job-1' },
  'job.resume': { jobId: 'job-1' },
  'job.recoverable': { projectId: 'p' },
  'segments.list': { projectId: 'p', offset: 0, limit: 10, status: 'untranslated', search: 'mock' },
  'segments.suggest': { projectId: 'p', segmentId: 'strings:line-1' },
  'segments.update': { projectId: 'p', segmentId: 'strings:line-1', target: 'x' },
  'retro.pickPs3': {},
  'retro.pickImage': {},
  'retro.profileTemplate': { selection: '00000000-0000-4000-8000-000000000000' },
  'retro.importProfile': { selection: '00000000-0000-4000-8000-000000000000', targetLanguage: 'pt-BR' },
  'retro.list': {},
  'retro.get': { id: 'a'.repeat(64) },
  'retro.translateBatch': { id: 'a'.repeat(64), providerId: 'mock', cursor: 0 },
  'retro.edit': { id: 'a'.repeat(64), segmentId: 'start', target: 'Iniciar' },
  'retro.export': { id: 'a'.repeat(64) },
  'retro.launch': { id: 'a'.repeat(64) },
  'dialog.pickFolder': {},
  'validation.list': { projectId: 'p' },
  'provider.status': { providerId: 'ollama' },
  'installer.testPatch': { projectId: 'p', outputDir: '/out', category: 'menu' },
  'installer.build': { projectId: 'p', outputDir: '/out', title: 'T', authors: ['A'], license: 'CC-BY-4.0' },
  'project.updateSettings': { projectId: 'p', reviewer: 'codex', styleGuide: 'Trate o jogador por você.' },
  'glossary.list': { projectId: 'p' },
  'glossary.suggest': { projectId: 'p', providerId: 'mock' },
  'glossary.accept': { projectId: 'p' },
  'glossary.save': { projectId: 'p', entries: [{ term: 'writ', translation: 'salvo-conduto', caseSensitive: false, kind: 'item' }] },
};

describe('ipc router', () => {
  it('rejects unknown channels (including prototype keys)', async () => {
    const dispatch = createRouter(new MockCoreService().handlers);
    await expect(dispatch('fs.readFile', {})).rejects.toBeInstanceOf(UnknownChannelError);
    await expect(dispatch('constructor', {})).rejects.toBeInstanceOf(UnknownChannelError);
    await expect(dispatch(42, {})).rejects.toBeInstanceOf(UnknownChannelError);
  });

  it('rejects invalid payloads without calling the handler', async () => {
    const core = new MockCoreService();
    const spy = vi.fn(core.handlers['project.open']);
    const dispatch = createRouter({ ...core.handlers, 'project.open': spy });
    const res = (await dispatch('project.open', { projectId: '' })) as { ok: boolean; error?: { code: string } };
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('VALIDATION_FAILED');
    expect(spy).not.toHaveBeenCalled();
    expect(((await dispatch('job.start', { projectId: 'p', kind: 'rm -rf' })) as { ok: boolean }).ok).toBe(false);
  });

  it('covers every contract channel and every mock response satisfies its schema', async () => {
    expect(Object.keys(validRequests).sort()).toEqual(Object.keys(IpcChannels).sort());
    const core = new MockCoreService();
    const dispatch = createRouter(core.handlers);
    for (const [channel, req] of Object.entries(validRequests)) {
      const res = (await dispatch(channel, req)) as { ok: boolean; error?: unknown };
      expect(res.ok, `${channel}: ${JSON.stringify(res.error)}`).toBe(true);
    }
    core.dispose();
  });

  it('turns handler exceptions and bad handler output into errors without leaking details', async () => {
    const core = new MockCoreService();
    const dispatch = createRouter({
      ...core.handlers,
      'project.open': () => {
        throw new Error('secret path /home/user');
      },
      'job.cancel': () => ({ nope: true }) as never,
    });
    const a = (await dispatch('project.open', { projectId: 'p' })) as { ok: boolean; error: { message: string } };
    expect(a.ok).toBe(false);
    expect(a.error.message).not.toContain('/home/user');
    const b = (await dispatch('job.cancel', { jobId: 'j' })) as { ok: boolean };
    expect(b.ok).toBe(false);
  });

  it('keeps the contract code of errors thrown by the core, without the original message', async () => {
    const core = new MockCoreService();
    const dispatch = createRouter({
      ...core.handlers,
      'project.open': () => {
        throw Object.assign(new Error('failed at /home/user/x'), { code: 'BUILD_FAILED' });
      },
      'job.cancel': () => {
        throw Object.assign(new Error('x'), { code: 'NOT_A_CODE' });
      },
    });
    const a = (await dispatch('project.open', { projectId: 'p' })) as { error: { code: string; message: string } };
    expect(a.error.code).toBe('BUILD_FAILED');
    expect(a.error.message).not.toContain('/home/user');
    const b = (await dispatch('job.cancel', { jobId: 'j' })) as { error: { code: string } };
    expect(b.error.code).toBe('SIDECAR_FAILED');
  });

  it('mock job emits pipeline events and can be cancelled', async () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const core = new MockCoreService((_e, p) => events.push(p.type));
    const dispatch = createRouter(core.handlers);
    await dispatch('job.start', { projectId: 'p', kind: 'translate' });
    vi.advanceTimersByTime(600);
    expect(events[0]).toBe('job.started');
    expect(events).toContain('batch.done');
    expect(events.at(-1)).toBe('job.finished');
    const r = (await dispatch('job.start', { projectId: 'p', kind: 'validate' })) as { value: { jobId: string } };
    const c = (await dispatch('job.cancel', { jobId: r.value.jobId })) as { value: { cancelled: boolean } };
    expect(c.value.cancelled).toBe(true);
    vi.useRealTimers();
  });
});

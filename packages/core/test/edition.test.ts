import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSegment } from '@babelforge/workspace';
import type { ProjectManifest, Segment } from '@babelforge/contracts';
import { saveSegments, layout, writeJson } from '../src/pipeline/project-files.js';
import { reuseEdition } from '../src/pipeline/translation-plan.js';

const at = '2026-02-01T01:23:45Z';
const project: ProjectManifest = {
  schemaVersion: 1, id: '01G00000000000000000000001', gameId: 'manual:example', name: 'Example',
  gameTitle: 'Example', adapterId: 'unreal-legacy', adapterVersion: '0.1.0', baseline: { files: {} },
  createdAt: at, updatedAt: at, languages: { source: 'en', target: 'pt-BR' },
  translation: { providerChain: ['codex'], maxRetries: 1, batchSize: 30 },
  credits: { authors: [], translationLicense: 'CC-BY-4.0' },
};
const ctx = { project, characters: [], glossary: [] };
const original = buildSegment({
  id: 'unreal:source', source: 'Hello %s', tokenProfile: 'unreal',
  context: { file: 'Content/Localizedint.lbf', key: 'Menu/Welcome', scene: 'Gui.int', category: 'menu' },
});
const donor: Segment = { ...original, id: 'unreal:donor', status: 'translated', target: 'Olá %s', translatedBy: 'codex/test' };

describe('opt-in translation reuse across editions', () => {
  let root: string;
  const ids = new Set([original.id]);
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'bf-edition-'));
    await writeJson(layout(root).manifest, { ...project, id: '01G00000000000000000000002' });
    await saveSegments(root, [donor]);
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('preserves provider provenance and destination context without implying review', async () => {
    const dest = { ...original, context: { ...original.context, file: 'ContentBaked/pc/Localizedint.lbf' } };
    expect(await reuseEdition(root, [dest], ids, ctx, 'codex')).toEqual([
      { ...dest, status: 'translated', translatedBy: 'codex/test', target: donor.target, issues: [] },
    ]);
  });

  it('never overwrites another scope, provider, edited target or context', async () => {
    const other = { ...original, context: { ...original.context, speaker: 'Visitor' } };
    const saved = { ...original, target: 'Draft' };
    expect(await reuseEdition(root, [original], new Set(), ctx, 'codex')).toEqual([original]);
    expect(await reuseEdition(root, [original], ids, ctx, 'claude')).toEqual([original]);
    expect(await reuseEdition(root, [other, saved], ids, ctx, 'codex')).toEqual([other, saved]);
  });

  it('rejects ambiguous translations and missing format tokens', async () => {
    await saveSegments(root, [donor, { ...donor, id: 'unreal:second', target: 'Oi %s' }]);
    expect(await reuseEdition(root, [original], ids, ctx, 'codex')).toEqual([original]);
    await saveSegments(root, [{ ...donor, target: 'Olá' }]);
    expect(await reuseEdition(root, [original], ids, ctx, 'codex')).toEqual([original]);
  });

  it('refuses a different language pair or the same project', async () => {
    for (const p of [project, { ...project, id: '01G00000000000000000000003', languages: { source: 'en', target: 'es' } }]) {
      await writeJson(layout(root).manifest, p);
      await expect(reuseEdition(root, [original], ids, ctx, 'codex')).rejects.toMatchObject({ error: { code: 'WORKSPACE_MISSING' } });
    }
  });
});

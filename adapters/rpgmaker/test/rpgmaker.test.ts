import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSegment, runAdapterConformance } from '@babelforge/adapter-kit';
import type { AdapterContext } from '@babelforge/contracts';
import { describe, expect, it } from 'vitest';
import adapter from '../src/index.js';

describe('RPG Maker readable data', () => {
  it.each([
    ['rpgmaker-mz', '', 'rmmz_core.js'],
    ['rpgmaker-mv', 'www/', 'rpg_core.js'],
  ] as const)('round-trips Japanese text in %s', async (engine, layout, marker) => {
    const scratch = await mkdtemp(join(tmpdir(), 'bf-rpgmaker-'));
    try {
      const installDir = join(scratch, 'game');
      const workDir = join(scratch, 'work');
      const root = join(installDir, layout);
      await mkdir(join(root, 'js'), { recursive: true });
      await mkdir(join(root, 'data'), { recursive: true });
      await mkdir(workDir);
      await writeFile(join(root, 'js', marker), '// Synthetic engine marker');
      const data = {
        'System.json': { gameTitle: '小さな冒険', versionId: 48, terms: { commands: ['開始'], messages: { obtained: '%1 を入手' } } },
        'Items.json': [null, { id: 1, name: '薬', description: '体力を回復する。', price: 5 }],
        'Map001.json': { displayName: '町', events: [null, { id: 1, pages: [{ list: [
          { code: 401, parameters: ['\\N[1]、こんにちは。'] },
          { code: 102, parameters: [['はい', 'いいえ'], 0] },
          { code: 355, parameters: ['console.log("プレイヤー");'] },
        ] }] }] },
      };
      for (const [file, value] of Object.entries(data)) await writeFile(join(root, 'data', file), JSON.stringify(value));
      expect(await runAdapterConformance(adapter, { fixtureDir: installDir, workDir: join(scratch, 'conformance') }))
        .toEqual({ level: 'L2', failures: [] });
      const context = {
        game: { id: 'manual:rpg', title: 'RPG fixture', installDir, store: 'manual', executables: [], detectedAt: new Date().toISOString() },
        project: { id: '01JZ0000000000000000000000', languages: { source: 'ja', target: 'pt-BR' } },
        workDir, signal: new AbortController().signal,
      } as AdapterContext;
      expect(await adapter.inspect(context)).toMatchObject({ engine: { engine }, estimatedSegments: 9, blockers: [] });
      const extracted = await adapter.extract(context);
      const dialogue = extracted.find((segment) => segment.source.includes('\\N[1]'))!;
      const item = extracted.find((segment) => segment.source === '薬')!;
      const menu = extracted.find((segment) => segment.source === '開始')!;
      const chosen = [
        { ...buildSegment(dialogue), target: 'Olá, \\N[1].', status: 'translated' as const },
        { ...buildSegment(item), target: 'Remédio', status: 'translated' as const },
        { ...buildSegment(menu), target: 'Iniciar', status: 'translated' as const },
      ];
      await expect(adapter.apply(context, [{ ...chosen[0]!, target: 'Olá' }])).rejects.toThrow('control codes');
      expect(await adapter.apply(context, chosen)).toMatchObject({ appliedSegments: 3 });
      await adapter.build(context, chosen);
      expect(await adapter.verify(context, chosen)).toMatchObject({ ok: true, checkedSegments: 3 });
      const built = JSON.parse(await readFile(join(workDir, 'build', layout, 'data/Map001.json'), 'utf8'));
      expect(built.events[1].pages[0].list[2]).toEqual(data['Map001.json'].events[1]?.pages[0]?.list[2]);
      expect(JSON.parse(await readFile(join(root, 'data/Map001.json'), 'utf8'))).toEqual(data['Map001.json']);
    } finally { await rm(scratch, { recursive: true, force: true }); }
  });
});

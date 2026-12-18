import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAdapterConformance } from '@babelforge/adapter-kit';
import { expect, it } from 'vitest';
import { createUnityAdapter } from '../src/index.js';

// Exercise the adapter's process and JSON boundary independently of the .NET format tests.
it('round trips both supported file paths through an isolated protocol fixture', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bf-unity-contract-'));
  try {
    const fixtureDir = join(root, 'fixture');
    await mkdir(join(fixtureDir, 'Game_Data/Managed'), { recursive: true });
    for (const file of ['Game_Data/resources.assets', 'Game_Data/Managed/Example.Localization.dll']) {
      await writeFile(join(fixtureDir, file), JSON.stringify({ file, asset: 'strings', key: 'menu.start', source: 'Início' }));
    }
    const code = `
      const fs = require('node:fs'), path = require('node:path');
      const req = JSON.parse(fs.readFileSync(0, 'utf8'));
      const files = ['Game_Data/resources.assets', 'Game_Data/Managed/Example.Localization.dll'];
      const entries = files.map(file => JSON.parse(fs.readFileSync(path.join(req.root, file), 'utf8')));
      if (req.method === 'apply') {
        for (const row of entries) {
          const change = req.changes.find(c => c.file === row.file);
          if (change) row.source = change.target;
          const dest = path.join(req.output, row.file);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, JSON.stringify(row));
        }
      }
      console.log(JSON.stringify({ entries, files }));
    `;
    const adapter = createUnityAdapter(process.execPath, ['-e', code]);
    expect(await runAdapterConformance(adapter, { fixtureDir, workDir: join(root, 'work') }))
      .toEqual({ level: 'L2', failures: [] });
    const broken = createUnityAdapter(process.execPath, ['-e', 'console.log("{}")']);
    const result = await runAdapterConformance(broken, { fixtureDir, workDir: join(root, 'invalid') });
    expect(result.level).toBe('L0');
    expect(result.failures.join(' ')).toContain('Invalid bf-unity response');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 20_000);

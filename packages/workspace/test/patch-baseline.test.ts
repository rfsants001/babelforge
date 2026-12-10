import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { installedPatchBaseline } from '../src/patch-baseline.js';

it('uses the verified original of an installed patch without touching the live files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bf-baseline-'));
  const patchId = '01M9CJYMEGCBCKFNG70Z0Z9AGX';
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  async function put(path: string, content: string) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  try {
    expect(await installedPatchBaseline(root, patchId)).toBeUndefined();
    await put('Data/Dialogue.txt', 'Bom dia');
    await put('Data/Menu.txt', 'Jogar');
    await put('.babelforge/backup/' + patchId + '/files/0001', 'Good morning');
    await put('.babelforge/receipts/' + patchId + '/install-receipt.json', JSON.stringify({
      receiptVersion: 1, patchId,
      files: [
        { op: 'diff', path: 'Data/Dialogue.txt', before: sha('Good morning'), after: sha('Bom dia'), backup: 'files/0001' },
        { op: 'add', path: 'Data/Menu.txt', after: sha('Jogar') },
      ],
    }));
    const baseline = await installedPatchBaseline(root, patchId);
    expect(await readFile((await baseline!('Data/Dialogue.txt'))!, 'utf8')).toBe('Good morning');
    expect(await baseline!('Data/Menu.txt')).toBeNull();
    expect(await readFile(join(root, 'Data/Dialogue.txt'), 'utf8')).toBe('Bom dia');
    await put('Data/Dialogue.txt', 'Unexpected override');
    await expect(baseline!('Data/Dialogue.txt')).rejects.toThrow(/differs from its receipt/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

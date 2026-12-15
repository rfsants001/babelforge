import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

import { createNesFixture, LABEL_OFFSET } from './fixtures/retro-nes.js';

const appDir = process.env['BF_RETRO_TEST_APP'] ?? resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('opens console games from the library and exports an edited cartridge as a copy and a patch', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'bf-e2e-retro-'));
  let app: ElectronApplication | undefined;
  try {
    const rom = join(scratch, 'synthetic.nes');
    const profile = join(scratch, 'synthetic.bfretro.json');
    const output = join(scratch, 'output');
    const original = createNesFixture();
    await writeFile(rom, original);
    await mkdir(output);
    await writeFile(profile, JSON.stringify({
      version: 1, title: 'Synthetic Cartridge', platform: 'nes',
      sha256: createHash('sha256').update(original).digest('hex'), sourceLanguage: 'en', encoding: 'ascii',
      slots: [{ id: 'start', offset: LABEL_OFFSET, capacity: 16, category: 'menu' }],
    }));
    const executablePath = process.env['BF_RETRO_TEST_ELECTRON'];
    app = await electron.launch({
      ...(executablePath ? { executablePath } : {}),
      args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), `--user-data-dir=${join(scratch, 'user-data')}`, appDir],
      env: { ...process.env, BF_MOCK_CORE: '' },
    });
    await app.evaluate(({ dialog }, answers) => {
      const queue = [...answers];
      dialog.showOpenDialog = (() => {
        const next = queue.shift();
        return Promise.resolve(next ? { canceled: false, filePaths: [next] } : { canceled: true, filePaths: [] });
      }) as typeof dialog.showOpenDialog;
    }, [rom, profile, output]);
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Pular introdução' }).click();
    await page.getByRole('navigation').getByRole('link', { name: 'Biblioteca', exact: true }).click();
    const categories = page.getByRole('navigation', { name: 'Tipos de jogos' });
    await expect(categories.getByRole('link', { name: 'Jogos de PC' })).toHaveAttribute('aria-current', 'page');
    await categories.getByRole('link', { name: 'Retrô' }).click();
    await expect(page).toHaveURL(/library\/retro$/);
    await expect(categories.getByRole('link', { name: 'Retrô' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { name: 'Jogos de console', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Escolher ROM ou imagem de disco' }).click();
    await expect(page.getByText('synthetic.nes', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Importar perfil de texto' }).click();
    const review = page.getByRole('region', { name: 'Revisar textos' });
    await expect(review.getByText('START', { exact: true })).toBeVisible();
    const exportButton = page.getByRole('button', { name: 'Exportar patch e cópia para jogar' });
    await expect(exportButton).toBeDisabled();
    await review.getByRole('textbox').fill('INICIAR');
    await review.getByRole('button', { name: 'Salvar start' }).click();
    await expect(exportButton).toBeEnabled();
    await exportButton.click();
    await expect(page.getByRole('button', { name: 'Escolher emulador e jogar' })).toBeVisible();
    const dirs = await readdir(output);
    const out = join(output, dirs[0]!);
    expect((await readFile(join(out, 'translated.nes'))).toString('ascii', LABEL_OFFSET, LABEL_OFFSET + 7)).toBe('INICIAR');
    expect((await readFile(join(out, 'translation.bps'))).toString('ascii', 0, 4)).toBe('BPS1');
    expect((await readFile(rom)).equals(original)).toBe(true);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(scratch, { recursive: true, force: true });
  }
});

import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test } from '@playwright/test';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureGame = join(appDir, '..', '..', 'fixtures', 'fixture-game-json', 'game');

for (const [id, label] of [['claude-code', 'Claude Code'], ['codex', 'Codex']] as const) {
  test(`translates the synthetic game with the ${label} subscription`, async () => {
    test.skip(!['all', id].includes(process.env['BF_E2E_SUBSCRIPTION'] ?? ''), 'Requires an authenticated CLI and uses subscription quota.');
    test.setTimeout(360_000);

    const scratch = await mkdtemp(join(tmpdir(), 'bf-e2e-subscription-'));
    const gameDir = join(scratch, 'game');
    const env = { ...process.env, BF_MOCK_CORE: '', BF_MOCK_PROVIDER: '' };
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']) {
      delete (env as NodeJS.ProcessEnv)[key];
    }

    const app = await electron.launch({
      args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), `--user-data-dir=${join(scratch, 'profile')}`, appDir],
      env,
    }).catch(async (error: unknown) => {
      await rm(scratch, { recursive: true, force: true });
      throw error;
    });
    try {
      await cp(fixtureGame, gameDir, { recursive: true });
      await app.evaluate(({ dialog }, dir) => {
        dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog;
      }, gameDir);
      const page = await app.firstWindow();
      await page.getByRole('button', { name: 'Pular introdução', exact: true }).click();
      await page.getByRole('link', { name: 'IA de tradução', exact: true }).first().click();
      await page.getByRole('radio', { name: label, exact: true }).check();
      await page.getByRole('button', { name: 'Salvar', exact: true }).click();
      await expect(page.getByText(/^Salvo\. IA pronta/)).toBeVisible();
      await page.getByRole('link', { name: 'Biblioteca', exact: true }).first().click();
      await page.getByRole('button', { name: 'Adicionar pasta' }).click();
      await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
      await page.getByRole('button', { name: 'Ver relatório' }).click();
      await page.getByRole('button', { name: 'Criar projeto' }).click();
      const translate = page.getByRole('button', { name: 'Traduzir', exact: true });
      await expect(translate).toBeEnabled();
      await translate.click();
      await expect(page.getByText('Concluído', { exact: true })).toBeVisible({ timeout: 300_000 });
      await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    } finally {
      await app.close().catch(() => undefined);
      await rm(scratch, { recursive: true, force: true });
    }
  });
}

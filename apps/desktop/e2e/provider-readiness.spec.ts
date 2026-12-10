import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

/**
 * Core real + provider openai-compatible de verdade (sem BF_MOCK_PROVIDER): a tela de projeto
 * precisa explicar o estado da IA e não iniciar a tradução enquanto ela não estiver pronta.
 */
const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const fixtureGame = join(appDir, '..', '..', 'fixtures', 'fixture-game-json', 'game');
const shots = process.env['BF_E2E_SHOTS'];

let server: Server;
let modelsUrl: string;

test.beforeAll(async () => {
  // Servidor OpenAI-compatível falso que responde, mas não tem o modelo configurado.
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'outro-modelo:latest' }] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  modelsUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

test.afterAll(async () => {
  await new Promise((r) => server?.close(r));
});

async function openProject(baseUrl: string): Promise<{ app: ElectronApplication; page: Page; scratch: string }> {
  const scratch = await mkdtemp(join(tmpdir(), 'bf-e2e-ai-'));
  const gameDir = join(scratch, 'game');
  await cp(fixtureGame, gameDir, { recursive: true });
  const app = await electron.launch({
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), `--user-data-dir=${join(scratch, 'user-data')}`, appDir],
    env: { ...process.env, BF_MOCK_PROVIDER: '', BF_MOCK_CORE: '', BF_OPENAI_MODEL: 'qwen2.5:7b', BF_OPENAI_BASE_URL: baseUrl },
  });
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog;
  }, gameDir);
  const page = await app.firstWindow();
  await page.getByRole('button', { name: 'Pular introdução', exact: true }).click();
  await page.getByRole('button', { name: 'Adicionar pasta' }).click();
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await page.getByRole('button', { name: 'Ver relatório' }).click();
  await page.getByRole('button', { name: 'Criar projeto' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projeto e progresso' })).toBeVisible();
  return { app, page, scratch };
}

for (const c of [
  // Porta 9 (discard): nada escuta, a conexão é recusada na hora.
  { name: 'IA fora do ar', baseUrl: () => 'http://127.0.0.1:9/v1', title: 'O Babelforge não conseguiu se conectar à IA', hint: 'abra o programa' },
  { name: 'modelo ausente', baseUrl: () => modelsUrl, title: 'Modelo de IA ausente', hint: 'Baixe o modelo qwen2.5:7b' },
]) {
  test(`${c.name}: explica o problema e não inicia a tradução`, async () => {
    const { app, page, scratch } = await openProject(c.baseUrl());
    try {
      const status = page.locator('#provider-readiness');
      await expect(status).toContainText(c.title);
      await expect(status).toContainText(c.hint);
      await expect(page.getByRole('button', { name: 'Verificar novamente' })).toBeVisible();

      const translate = page.getByRole('button', { name: 'Traduzir' });
      await expect(translate).toHaveAttribute('aria-disabled', 'true');
      await translate.click({ force: true });
      // Nenhum job nasce: a barra de progresso só aparece quando a tradução começa.
      await page.waitForTimeout(500);
      await expect(page.getByRole('progressbar', { name: 'Progresso da tradução' })).toHaveCount(0);
      if (shots) await page.screenshot({ path: join(shots, `${c.name.replace(/\s+/g, '-')}.png`), fullPage: true });
    } finally {
      await app.close().catch(() => undefined);
      await rm(scratch, { recursive: true, force: true });
    }
  });
}

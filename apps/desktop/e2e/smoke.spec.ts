import { existsSync } from 'node:fs';
import { cp, mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const repoRoot = resolve(appDir, '..', '..');
const fixtureGame = join(repoRoot, 'fixtures', 'fixture-game-json', 'game');

/**
 * Ferramentas: env > build do sidecar (`BF_SIDECARS_TARGET` ou `sidecars/target` do repo) > stub "MZ" para o .exe.
 * O instalador só embute o .exe do patcher e checa o cabeçalho PE, então um stub basta fora do Windows.
 */
async function resolveToolEnv(scratch: string): Promise<Record<string, string>> {
  const roots = [join(repoRoot, 'sidecars', 'target')];
  const extra = process.env['BF_SIDECARS_TARGET'];
  if (extra) roots.unshift(extra);
  const first = (...c: string[]): string | undefined => c.find((p) => existsSync(p));
  const exe =
    process.env['BF_PATCHER_EXE'] ?? first(...roots.map((r) => join(r, 'x86_64-pc-windows-msvc', 'release', 'bf-patcher.exe')));
  const bin =
    process.env['BF_PATCHER_BIN'] ?? first(...roots.flatMap((r) => [join(r, 'release', 'bf-patcher'), join(r, 'debug', 'bf-patcher')]));
  const env: Record<string, string> = {};
  if (exe) env['BF_PATCHER_EXE'] = exe;
  else {
    const stub = join(scratch, 'bf-patcher-stub.exe');
    // Stub PE mínimo (MZ + e_lfanew + "PE\0\0"): o gerador do instalador confere o cabeçalho PE.
    const pe = Buffer.alloc(0x200);
    pe.write('MZ', 0, 'latin1');
    pe.writeUInt32LE(0x80, 0x3c);
    pe.write('PE\0\0', 0x80, 'latin1');
    await writeFile(stub, pe);
    env['BF_PATCHER_EXE'] = stub;
  }
  if (bin) env['BF_PATCHER_BIN'] = bin;
  return env;
}

let scratch: string;
let app: ElectronApplication;
let page: Page;
const consoleErrors: string[] = [];

test.beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'bf-e2e-'));
  const gameDir = join(scratch, 'game');
  await cp(fixtureGame, gameDir, { recursive: true });
  const userData = join(scratch, 'user-data');
  const outDir = join(scratch, 'out');

  const toolEnv = await resolveToolEnv(scratch);
  app = await electron.launch({
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), `--user-data-dir=${userData}`, appDir],
    // Core real (BF_MOCK_CORE vazio) + provider mock no lugar do `ollama` da UI.
    env: { ...process.env, ...toolEnv, BF_MOCK_PROVIDER: '1', BF_MOCK_CORE: '' },
  });

  // O app só aceita pastas vindas do diálogo nativo: stub de dialog.showOpenDialog no main,
  // devolvendo a pasta do jogo na 1ª chamada (adicionar) e a de saída na 2ª (gerar instalador).
  await app.evaluate(({ dialog }, answers) => {
    const queue = [...answers];
    dialog.showOpenDialog = (() => {
      const next = queue.shift();
      return Promise.resolve(next === undefined ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [next] });
    }) as typeof dialog.showOpenDialog;
  }, [gameDir, outDir]);

  page = await app.firstWindow();
  await expect(page.getByRole('heading', { level: 1, name: /Seu próximo jogo/ })).toBeVisible();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  const comparison = page.getByRole('slider', { name: 'Divisória entre o original e a tradução' });
  await comparison.press('ArrowRight');
  await expect(comparison).toHaveAttribute('aria-valuetext', '50% original, 50% traduzido');
  await expect(page.getByRole('button', { name: 'Pular introdução' })).toBeVisible();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Ir para o Início', exact: true }).click();
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`console.error: ${m.text()}`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
  await page.waitForLoadState('domcontentloaded');
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

async function checkWidths() {
  const original = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    const values = { size: window.getContentSize(), minimum: window.getMinimumSize() };
    window.setMinimumSize(320, 320);
    return values;
  });
  try {
    for (const [width, height, zoom] of [[640, 900, 2], [960, 680, 1.25], [1280, 800, 1.5], [1440, 900, 1]] as const) {
      await app.evaluate(({ BrowserWindow }, size) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        window.setContentSize(size.width, size.height);
        window.webContents.setZoomFactor(size.zoom);
      }, { width, height, zoom });
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      const overflow = await page.evaluate(() => {
        const root = document.documentElement;
        const main = document.querySelector('main');
        return Math.max(root.scrollWidth - root.clientWidth, main ? main.scrollWidth - main.clientWidth : 0);
      });
      expect(overflow, `overflow at ${width} with zoom ${zoom}`).toBeLessThanOrEqual(1);
    }
  } finally {
    await app.evaluate(({ BrowserWindow }, prior) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.webContents.setZoomFactor(1);
      window.setMinimumSize(prior.minimum[0]!, prior.minimum[1]!);
      window.setContentSize(prior.size[0]!, prior.size[1]!);
    }, original);
  }
}

test('fluxo completo: adicionar jogo, relatório, projeto, tradução, editor e instalador', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Biblioteca', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Biblioteca' })).toBeVisible();

  // Biblioteca: o botão abre o diálogo nativo (stubado) e preenche a pasta; depois confirma.
  await page.getByRole('button', { name: 'Adicionar pasta' }).click();
  await expect(page.getByLabel('Pasta do jogo')).not.toHaveValue('');
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
  const viewReport = page.getByRole('button', { name: 'Ver relatório' });
  await expect(viewReport).toHaveCount(1);

  // Relatório de compatibilidade.
  await viewReport.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Relatório de compatibilidade' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Você pode criar um projeto' }).getByText('Engine detectada', { exact: true })).toBeVisible();
  const create = page.getByRole('button', { name: 'Criar projeto' });
  await expect(create).toBeEnabled();
  await create.press('Enter');

  // Projeto: traduzir e esperar a conclusão.
  await expect(page.getByRole('heading', { level: 1, name: 'Projeto e progresso' })).toBeVisible();
  await page.getByRole('button', { name: 'Traduzir' }).press('Enter');
  await expect(page.getByText('Concluído', { exact: true })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Progresso da tradução' })).toHaveAttribute('aria-valuenow', '100');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await checkWidths();

  // Editor: grade com segmentos traduzidos pelo provider mock.
  await page.getByRole('link', { name: 'Editor', exact: true }).click();
  const table = page.getByRole('table', { name: 'Editor' });
  await expect(table).toBeVisible();
  await expect(page.getByRole('row').nth(1)).toBeVisible();
  expect(await page.getByRole('row').count()).toBeGreaterThan(1);
  await expect(table).toContainText('[pt-BR]');
  await checkWidths();
  const cell = table.locator('.cell-btn').first();
  await cell.press('Enter');
  const input = table.locator('textarea');
  await expect(input).toBeFocused();
  const prior = await input.inputValue();
  await input.fill(prior + '!');
  await input.press('Enter');
  await expect(cell).toBeFocused();
  await expect(cell).toContainText(prior + '!');
  // A missing target must not reach the folder picker. Follow the alert back to the same row.
  const segmentId = await table.locator('[data-segment]').first().getAttribute('data-segment');
  expect(segmentId).toBeTruthy();
  await cell.press('Enter');
  await input.fill('');
  await input.press('Enter');
  await expect(cell).toBeFocused();
  const exportLink = page.getByRole('link', { name: 'Exportar instalador', exact: true });
  await exportLink.press('Enter');
  await page.getByRole('button', { name: 'Gerar instalador' }).press('Enter');
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.getByTestId('installer-path')).toHaveCount(0);
  await page.locator('a[href*="focus="]').first().press('Enter');
  await expect(cell).toBeFocused();
  await expect(table.locator('[data-segment]').first()).toHaveAttribute('data-segment', segmentId!);
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await input.fill(prior);
  await input.press('Enter');
  await expect(cell).toBeFocused();

  // Instalador: a pasta de saída vem do diálogo (2ª resposta do stub).
  await exportLink.press('Enter');
  await checkWidths();
  await page.getByRole('button', { name: 'Gerar instalador' }).press('Enter');
  const installerPath = page.getByTestId('installer-path');
  await expect(installerPath).toContainText('.exe');
  const exePath = (await installerPath.textContent())?.trim() ?? '';
  expect((await stat(exePath)).size).toBeGreaterThan(1024);
  const fh = await open(exePath, 'r');
  try {
    const head = Buffer.alloc(2);
    await fh.read(head, 0, 2, 0);
    expect(head.toString('latin1')).toBe('MZ');
  } finally {
    await fh.close();
  }

  expect(consoleErrors).toEqual([]);
});

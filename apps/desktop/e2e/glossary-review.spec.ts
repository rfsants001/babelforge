import { existsSync } from 'node:fs';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const repoRoot = resolve(appDir, '..', '..');
const fixtureGame = join(repoRoot, 'fixtures', 'fixture-game-json', 'game');
/** Segmento que a revisão mock marca como "fix" ("Halt, traveler! ..."). */
const FLAGGED = 'dialogue:/0/lines/0/text';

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

  const toolEnv = await resolveToolEnv(scratch);
  app = await electron.launch({
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), `--user-data-dir=${userData}`, appDir],
    // Core real (BF_MOCK_CORE vazio) + provider mock no lugar do `ollama` da UI.
    env: { ...process.env, ...toolEnv, BF_MOCK_PROVIDER: '1', BF_MOCK_CORE: '', BF_MOCK_REVIEW_FIX: FLAGGED },
  });

  // O app só aceita pastas vindas do diálogo nativo: stub de dialog.showOpenDialog no main,
  // devolvendo a pasta do jogo na 1ª chamada (adicionar) e a de saída na 2ª (gerar instalador).
  await app.evaluate(({ dialog }, answers) => {
    const queue = [...answers];
    dialog.showOpenDialog = (() => {
      const next = queue.shift();
      return Promise.resolve(next === undefined ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [next] });
    }) as typeof dialog.showOpenDialog;
  }, [gameDir]);

  page = await app.firstWindow();
  await page.getByRole('button', { name: 'Pular introdução', exact: true }).click();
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

test('glossário com aprovação humana, revisão por IA e sugestão aplicada no editor', async () => {
  // Biblioteca -> relatório -> projeto (mesmo caminho do smoke).
  await page.getByRole('button', { name: 'Adicionar pasta' }).click();
  await expect(page.getByLabel('Pasta do jogo')).not.toHaveValue('');
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await page.getByRole('button', { name: 'Ver relatório' }).click();
  await page.getByRole('button', { name: 'Criar projeto' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projeto e progresso' })).toBeVisible();

  // Glossário: a IA sugere, mas nada entra antes de a pessoa aceitar.
  await page.getByRole('link', { name: 'Glossário', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Glossário' })).toBeVisible();
  await expect(page.getByText('Nenhum termo adicionado.')).toBeVisible();
  await page.getByRole('button', { name: 'Sugerir termos' }).click();
  await expect(page.getByRole('button', { name: 'Aceitar todas' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Nenhum termo adicionado.')).toBeVisible();
  const saved = page.locator('section[aria-labelledby="glossary-saved"]');
  await page.getByRole('checkbox', { name: /Velmora/ }).check();
  await page.getByRole('button', { name: 'Aceitar marcadas' }).click();
  await expect(saved).toContainText('Velmora');
  await page.getByRole('button', { name: 'Aceitar todas' }).click();
  await expect(page.getByRole('button', { name: 'Aceitar todas' })).toHaveCount(0);
  await expect(saved).toContainText('writ');

  // Revisão: liga o revisor e o guia de estilo no projeto e traduz.
  await page.getByRole('link', { name: /Projeto/ }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projeto e progresso' })).toBeVisible();
  await page.getByText('Configurações de revisão e estilo').click();
  await page.getByLabel('IA que revisa a tradução').selectOption('ollama');
  await page.getByLabel('Guia de estilo').fill('Trate o jogador por você, sem marcar gênero.');
  await page.getByRole('button', { name: 'Salvar configurações' }).click();
  await expect(page.getByText('Configurações salvas.')).toBeVisible();
  await page.getByRole('button', { name: 'Traduzir' }).click();
  await expect(page.getByText('Concluído', { exact: true })).toBeVisible({ timeout: 60_000 });

  // Editor: filtra os marcados, aplica a sugestão e o aviso some.
  await page.getByRole('link', { name: 'Editor', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Editor' })).toBeVisible();
  await page.getByLabel('Filtrar por status').selectOption('ai-review');
  const note = page.getByRole('region', { name: 'Revisão de IA' });
  await expect(note).toHaveCount(1);
  await expect(note).toContainText('(revisado)');
  await note.getByRole('button', { name: 'Aplicar sugestão' }).click();
  await expect(note).toHaveCount(0);
  await page.getByLabel('Filtrar por status').selectOption('all');
  await expect(page.getByRole('table', { name: 'Editor' })).toContainText('(revisado)');

  expect(consoleErrors).toEqual([]);
});

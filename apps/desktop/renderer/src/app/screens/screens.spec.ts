import { TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../app.routes';
import { CoreService } from '../core/core.service';
import { MockCoreService } from '../core/mock-core.service';
import { Workbench } from '../core/workbench.service';
import { DICTIONARY, I18nService } from '../i18n.service';

import { parseExchange } from './project-exchange';

it('preserves XLIFF inline placeholders when loading an external review', async () => {
  const hash = 'a'.repeat(64);
  const xml = [
    '<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" xmlns:bf="urn:babelforge:exchange:1" version="2.1" srcLang="en" trgLang="pt-BR">',
    '<file id="review" bf:build="' + hash + '" bf:adapter="fixture-json">',
    '<unit id="u1" name="ui:welcome" bf:hash="' + hash + '"><segment><source>Hello <ph id="1" equiv="{player}"/> at <ph id="2" equiv="{place}"/></source>',
    '<target>Em <ph id="2"/>, olá <ph id="1"/></target></segment></unit></file></xliff>',
  ].join('');
  expect((await parseExchange(xml)).entries).toEqual([{ id: 'ui:welcome', sourceHash: hash, reviewed: false, target: 'Em {place}, olá {player}' }]);
});

async function setup(url: string) {
  TestBed.configureTestingModule({
    providers: [provideRouter(routes, withComponentInputBinding()), { provide: CoreService, useClass: MockCoreService }],
  });
  const core = TestBed.inject(CoreService) as MockCoreService;
  const wb = TestBed.inject(Workbench);
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  await settle(harness);
  const el = harness.routeNativeElement as HTMLElement;
  return { core, wb, harness, el: () => harness.routeNativeElement as HTMLElement, root: el };
}

async function settle(h: RouterTestingHarness): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await h.fixture.whenStable();
    h.detectChanges();
    await new Promise((r) => setTimeout(r, 0));
  }
}

function button(el: HTMLElement, text: string): HTMLButtonElement {
  const b = [...el.querySelectorAll('button, a.btn')].find((x) => !x.closest('dialog:not([open])') && x.textContent?.trim() === text);
  if (!b) throw new Error(`button not found: ${text}`);
  return b as HTMLButtonElement;
}

/** Biblioteca -> Relatório -> Projeto pelo caminho feliz. */
async function toProject(url = '/library') {
  const ctx = await setup(url);
  button(ctx.el(), 'Ver relatório').click();
  await settle(ctx.harness);
  button(ctx.el(), 'Abrir projeto').click();
  await settle(ctx.harness);
  return ctx;
}

describe('Biblioteca', () => {
  it('filters the local collection and clears an empty result', async () => {
    const { el, harness } = await setup('/library');
    const input = el().querySelector<HTMLInputElement>('input[type=search]')!;
    for (const [query, count] of [['qUeSt', 1], ['steam', 1], ['missing-game', 0]] as const) {
      input.value = query;
      input.dispatchEvent(new Event('input'));
      await settle(harness);
      expect(el().querySelectorAll('li.card')).toHaveLength(count);
    }
    expect(el().textContent).toContain('Nenhum jogo encontrado');
    button(el(), 'Limpar busca').click();
    await settle(harness);
    expect(input.value).toBe('');
    expect(el().querySelectorAll('li.card')).toHaveLength(2);
  });

  it('lists games with engine, confidence and support level', async () => {
    const { el } = await setup('/library');
    const cards = el().querySelectorAll('li.card');
    expect(cards.length).toBe(2);
    expect(cards[0]?.textContent).toContain('Fixture Quest');
    expect(cards[0]?.textContent).toContain('Fixture JSON');
    expect(cards[0]?.textContent).toContain('95%');
    expect(cards[0]?.textContent).toContain('L2');
    expect(cards[1]?.textContent).toContain('sem suporte');
  });

  it('shows a translated error with a retry action', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter(routes, withComponentInputBinding()), { provide: CoreService, useClass: MockCoreService }] });
    (TestBed.inject(CoreService) as MockCoreService).failNext = { code: 'GAME_NOT_FOUND', message: 'x' };
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/library');
    await settle(harness);
    const el = harness.routeNativeElement as HTMLElement;
    expect(el.querySelector('[role=alert]')?.textContent).toContain('Jogo não encontrado');
    button(el, 'Tentar de novo').click();
    await settle(harness);
    expect(el.querySelectorAll('li.card').length).toBe(2);
  });

  it('adds a folder through the core', async () => {
    const { el, core, harness } = await setup('/library');
    button(el(), 'Adicionar pasta').click();
    await settle(harness);
    const input = el().querySelector('#folder-path') as HTMLInputElement;
    input.value = '/games/Outro';
    input.dispatchEvent(new Event('input'));
    await settle(harness);
    button(el(), 'Adicionar').click();
    await settle(harness);
    expect(core.calls).toContain('addFolder');
    expect(el().querySelectorAll('li.card').length).toBe(3);
  });
});

describe('Relatório de compatibilidade', () => {
  it('shows detected menu labels and content outside the adapter coverage', async () => {
    const { el, harness, wb } = await setup('/library');
    button(el(), 'Ver relatório').click();
    await settle(harness);
    const report = wb.report();
    wb.report.set({ ...report, data: { ...report.data!, textCoverage: [
      { kind: 'menu', status: 'included', segments: 382 },
      { kind: 'mods', status: 'unsupported' },
    ] } });
    await settle(harness);
    const coverage = el().querySelector('[aria-labelledby="text-coverage"]');
    expect(coverage?.textContent).toContain('382 trechos');
    expect(coverage?.textContent).toContain('Fora da cobertura');
  });

  it('copies only compatibility data to the shareable diagnostic', async () => {
    const { el, harness, wb } = await setup('/library');
    button(el(), 'Ver relatório').click();
    await settle(harness);
    const report = wb.report().data!;
    wb.report.set({ phase: 'ready', data: {
      ...report,
      blockers: [{ code: 'ADAPTER_UNAVAILABLE', message: 'Private blocker details' }],
      warnings: ['Private warning details'],
      textCoverage: [{ kind: 'menu', status: 'included', segments: 382 }],
    } });
    await settle(harness);

    const panel = el().querySelector<HTMLDetailsElement>('.report-diagnostic')!;
    panel.open = true;
    const summary = panel.querySelector('textarea')!.value;
    expect(JSON.parse(summary)).toMatchObject({
      engine: report.engine.engine,
      blockers: ['ADAPTER_UNAVAILABLE'],
      coverage: [{ kind: 'menu', status: 'included', segments: 382 }],
    });
    expect(summary).not.toMatch(/Private|Fixture Quest|data\/strings\.json|gameId/);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      button(panel, 'Copiar diagnóstico').click();
      await settle(harness);
      expect(writeText).toHaveBeenCalledWith(summary);
      expect(panel.querySelector('[role=status]')?.textContent).toContain('copiado');
      writeText.mockRejectedValueOnce(new Error('Clipboard unavailable'));
      button(panel, 'Copiar diagnóstico').click();
      await settle(harness);
      expect(panel.querySelector('[role=status]')?.textContent).toContain('copie manualmente');
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('shows evidence, adapter and strategy, and enables project creation', async () => {
    const { core, el, harness } = await setup('/library');
    vi.spyOn(core, 'removeGamePreview').mockResolvedValue({
      gameId: 'steam:1000001', title: 'Fixture Quest', hasProject: false, patchInstalled: false, jobRunning: false,
    });
    button(el(), 'Ver relatório').click();
    await settle(harness);
    const text = el().textContent ?? '';
    expect(el().querySelector('details.report-technical')?.hasAttribute('open')).toBe(false);
    expect(el().querySelector('.report-ready button')?.textContent).toContain('Criar projeto');
    expect(text).toContain('data/strings.json');
    expect(text).toContain('fixture-json');
    expect(text).toContain('Arquivos novos sobrepostos');
    expect(button(el(), 'Criar projeto').disabled).toBe(false);
  });

  it.each(['pt-BR', 'es', 'fr'])('creates a new project with translation target %s', async (language) => {
    const { core, el, harness, wb } = await setup('/library');
    vi.spyOn(core, 'removeGamePreview').mockResolvedValue({
      gameId: 'steam:1000001', title: 'Fixture Quest', hasProject: false, patchInstalled: false, jobRunning: false,
    });
    const create = vi.spyOn(core, 'createProject');
    button(el(), 'Ver relatório').click();
    await settle(harness);

    const select = el().querySelector<HTMLSelectElement>('select#translation-target')!;
    expect([...select.options].map((option) => option.value)).toEqual(['pt-BR', 'es', 'fr']);
    expect(select.value).toBe('pt-BR');
    select.value = language;
    select.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle(harness);

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ sourceLang: 'en', targetLang: language }));
    expect(wb.project().data?.languages).toEqual({ source: 'en', target: language });
    const direction = el().querySelector('dd.mono');
    expect(direction?.querySelector('.sr-only')?.textContent).toBe('para');
    expect(direction?.querySelector('[aria-hidden="true"]')?.textContent).toBe('→');
  });

  it('lets RPG Maker projects use a Japanese source language', async () => {
    const { core, el, harness, wb } = await setup('/library');
    const game = wb.games()[0]!;
    const base = wb.summaries()[game.id]!;
    wb.summaries.update((summaries) => ({
      ...summaries, [game.id]: { ...base, adapterId: 'rpgmaker-json', engine: { ...base.engine, engine: 'rpgmaker-mz' } },
    }));
    vi.spyOn(core, 'removeGamePreview').mockResolvedValue({
      gameId: game.id, title: game.title, hasProject: false, patchInstalled: false, jobRunning: false,
    });
    button(el(), 'Ver relatório').click();
    await settle(harness);
    const source = el().querySelector<HTMLSelectElement>('#translation-source')!;
    source.value = 'ja';
    source.dispatchEvent(new Event('change'));
    source.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle(harness);
    expect(wb.project().data?.languages).toEqual({ source: 'ja', target: 'pt-BR' });
  });

  it('reopens the existing project with its saved language', async () => {
    const { core, el, harness, wb } = await setup('/library');
    vi.spyOn(core, 'removeGamePreview').mockResolvedValue({
      gameId: 'steam:1000001', title: 'Fixture Quest', hasProject: true, projectName: 'Fixture Quest FR',
      patchInstalled: false, jobRunning: false,
    });
    button(el(), 'Ver relatório').click();
    await settle(harness);
    expect(el().querySelector('#translation-target')).toBeNull();
    button(el(), 'Abrir projeto').click();
    await settle(harness);
    expect(wb.project().data?.languages.target).toBe('fr');
  });

  it('disables "Criar projeto" with the reason when blocked', async () => {
    const { el, harness } = await setup('/library');
    const buttons = ([...el().querySelectorAll('li.card button')] as HTMLButtonElement[]).filter((b) => b.textContent?.includes('Ver relatório'));
    buttons[1]?.click();
    await settle(harness);
    const create = button(el(), 'Criar projeto');
    expect(create.disabled).toBe(true);
    expect(el().querySelector('#why')?.textContent).toContain('anticheat');
    expect(el().textContent).toContain('Bloqueios');
  });

  it('shows an empty state without a selected game', async () => {
    const { el } = await setup('/compatibility');
    expect(el().textContent).toContain('Nenhum jogo selecionado');
    expect(el().querySelector('.work-area bf-state a')?.getAttribute('href')).toContain('library');
  });
});

describe('Projeto e progresso', () => {
  it('flows Biblioteca -> Relatório -> Projeto', async () => {
    const { el, core } = await toProject();
    expect(core.calls).toContain('createProject');
    expect(el().textContent).toContain('Fixture PT-BR');
    expect(el().textContent).toContain('en');
    expect(el().textContent).toContain('Ollama');
    expect(button(el(), 'Traduzir').closest('.project-ai')).toBeTruthy();
    expect(el().querySelector('.project-total')?.textContent).toContain('trechos traduzidos ou revisados');
  });

  it('uses actual coverage for the Home meter and its accessible value', async () => {
    const { wb, el, harness } = await toProject();
    wb.job.set({
      id: 'large-game', kind: 'translate', state: 'running', progress: 1, batches: 8,
      coverage: { ready: 68115, total: 68116, deferred: 1 },
    });
    await harness.navigateByUrl('/home');
    await settle(harness);
    expect(el().querySelector('.home-job')?.textContent).toContain('99%');
    expect(el().querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('99');
    expect(el().querySelector<HTMLElement>('.heat-fill')?.style.width).toBe('99%');
  });

  it('tracks job progress from events, pauses, resumes and cancels', async () => {
    const { el, core, harness, wb } = await toProject();
    button(el(), 'Traduzir').click();
    await settle(harness);
    core.emit({ type: 'job.started', jobId: 'job-1', kind: 'translate' });
    await settle(harness);
    expect(el().querySelector('.job-usage')?.textContent).toContain('ainda não informou');
    core.emit({ type: 'job.progress', jobId: 'job-1', progress: 0.5 });
    core.emit({ type: 'batch.done', jobId: 'job-1', batchId: 'b1', usage: { inputTokens: 1000, outputTokens: 5, costUsd: 0.014 } });
    core.emit({ type: 'batch.done', jobId: 'job-1', batchId: 'b2', usage: { inputTokens: 42, outputTokens: 20 } });
    await settle(harness);
    const bar = el().querySelector('[role=progressbar]');
    expect(bar?.getAttribute('aria-valuenow')).toBe('50');
    const usage = el().querySelector('.job-usage')?.textContent;
    expect(usage).toContain('Tokens de entrada1.042');
    expect(usage).toContain('Tokens de saída25');
    expect(usage).toContain('0,014');
    expect(wb.segments().every((segment) => segment.target === '')).toBe(true);

    button(el(), 'Pausar').click();
    await settle(harness);
    core.emit({ type: 'job.progress', jobId: 'job-1', progress: 1 });
    await settle(harness);
    expect(el().querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('50');
    button(el(), 'Retomar').click();
    await settle(harness);
    expect(core.calls).toContain('pauseJob');
    expect(core.calls).toContain('resumeJob');
    core.emit({ type: 'job.progress', jobId: 'job-1', progress: 1 });
    await settle(harness);
    expect(el().querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('100');

    core.emit({ type: 'job.finished', jobId: 'job-1', ok: true });
    await settle(harness);
    expect(el().textContent).toContain('Concluído');
  });

  it('explains a locked translator temporary folder without exposing its path', async () => {
    const { el, core, harness } = await toProject();
    button(el(), 'Traduzir').click();
    await settle(harness);
    core.emit({
      type: 'job.finished', jobId: 'job-1', ok: false,
      error: { code: 'PROVIDER_UNAVAILABLE', message: "EBUSY: resource busy or locked, rmdir '/private/bf-agent-fixture'" },
    });
    await settle(harness);
    const error = el().querySelector('.project-job [role=alert]')?.textContent;
    expect(error).toContain('O Windows bloqueou a pasta temporária');
    expect(error).not.toContain('bf-agent');
  });

  it('explains a provider timeout in the translation panel', async () => {
    const { el, core, harness } = await toProject();
    button(el(), 'Traduzir').click();
    await settle(harness);
    core.emit({
      type: 'job.finished', jobId: 'job-1', ok: false,
      error: { code: 'PROVIDER_TIMEOUT', message: 'timeout after 150000ms' },
    });
    await settle(harness);
    expect(el().querySelector('.project-job [role=alert]')?.textContent)
      .toContain('A IA demorou demais para responder');
  });

  it('reports project coverage rather than the number of pipeline stages', async () => {
    const { el, core, harness } = await toProject();
    button(el(), 'Traduzir').click();
    await settle(harness);
    core.emit({ type: 'job.progress', jobId: 'job-1', progress: 0.25 });
    core.emit({ type: 'translation.progress', jobId: 'job-1', ready: 30_480, total: 68_116, deferred: 1 });
    await settle(harness);
    expect(el().querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('44');
    expect(el().textContent).toContain('30.480 de 68.116');
    core.emit({ type: 'job.finished', jobId: 'job-1', ok: false, error: { code: 'TRANSLATION_INCOMPLETE', message: 'one pending' } });
    await settle(harness);
    expect(el().textContent).toContain('Com pendências');
  });

  it('cancels a running job', async () => {
    const { el, core, harness } = await toProject();
    button(el(), 'Traduzir').click();
    await settle(harness);
    core.emit({ type: 'job.started', jobId: 'job-1', kind: 'translate' });
    await settle(harness);
    button(el(), 'Cancelar').click();
    await settle(harness);
    expect(core.calls).toContain('cancelJob');
    expect(el().textContent).toContain('Cancelado');
  });

  it.each([
    ['unreachable', 'não conseguiu se conectar', 'Ollama'],
    ['model_missing', 'Modelo de IA ausente', 'mock-1'],
    ['unconfigured', 'IA ainda não configurada', 'Trocar IA'],
  ] as const)('explains %s and rechecks readiness before starting', async (state, title, hint) => {
    const { el, core, harness } = await toProject();
    core.providerState = state;
    await harness.navigateByUrl('/library');
    await harness.navigateByUrl('/projects');
    await settle(harness);
    const status = el().querySelector('#provider-readiness');
    expect(status?.textContent).toContain(title);
    expect(status?.textContent).toContain(hint);
    const translate = button(el(), 'Traduzir');
    expect(translate.getAttribute('aria-describedby')).toBe('provider-readiness');
    expect(translate.getAttribute('aria-disabled')).toBe('true');
    translate.click();
    expect(core.calls).not.toContain('startJob');

    core.providerState = 'ready';
    button(el(), 'Verificar novamente').click();
    await settle(harness);
    expect(status?.textContent).toContain('IA pronta');
    expect(translate.hasAttribute('aria-disabled')).toBe(false);
    translate.click();
    await settle(harness);
    expect(core.calls).toContain('startJob');
  });

  it('shows an empty state without a project', async () => {
    const { el } = await setup('/projects');
    expect(el().textContent).toContain('Nenhum projeto aberto');
  });
});

describe('Glossário', () => {
  it('previews a CSV import and keeps existing terminology', async () => {
    const { el, core, harness } = await toProject();
    core.glossary = [{ term: 'Velmora', translation: 'Velmora', kind: 'place', caseSensitive: false }];
    await harness.navigateByUrl('/glossary');
    await settle(harness);
    const input = el().querySelector<HTMLInputElement>('#glossary-csv')!;
    input.closest('details')!.open = true;
    const csv = 'termo;tradução\nVELMORA;Velmória\nwrit;salvo-conduto\nWrit;permissão';
    Object.defineProperty(input, 'files', { value: [{ size: csv.length, text: async () => csv }] });
    input.dispatchEvent(new Event('change'));
    await settle(harness);
    expect(el().textContent).toContain('Novos termos (1) · Já existentes ou repetidos (2)');
    expect(core.calls).not.toContain('saveGlossary');
    button(el(), 'Importar novos termos').click();
    await settle(harness);
    expect(core.glossary).toMatchObject([{ term: 'Velmora', translation: 'Velmora' }, { term: 'writ', translation: 'salvo-conduto' }]);
  });

  it('adds only selected suggestions after approval', async () => {
    const { el, core, harness } = await toProject();
    await harness.navigateByUrl('/glossary');
    await settle(harness);
    button(el(), 'Sugerir termos').click();
    await settle(harness);
    expect(core.glossary).toEqual([]);
    const first = el().querySelector<HTMLInputElement>('#glossary-suggestions ~ .entries input[type=checkbox]');
    expect(first).not.toBeNull();
    first?.click();
    await settle(harness);
    button(el(), 'Aceitar marcadas').click();
    await settle(harness);
    expect(core.glossary.map((entry) => entry.term)).toEqual(['Velmora']);
    expect(core.glossarySuggestions.map((entry) => entry.term)).toEqual(['writ']);
  });

  it('shows a duplicate term error beside the field', async () => {
    const { el, core, harness } = await toProject();
    core.glossary = [{ term: 'Velmora', kind: 'place', caseSensitive: false }];
    await harness.navigateByUrl('/glossary');
    await settle(harness);
    button(el(), 'Adicionar termo').click();
    await settle(harness);
    const term = el().querySelector<HTMLInputElement>('#glossary-term')!;
    term.value = 'VELMORA';
    term.dispatchEvent(new Event('input'));
    el().querySelector<HTMLInputElement>('bf-glossary-form input[type=checkbox]')?.click();
    await settle(harness);
    el().querySelector('bf-glossary-form form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle(harness);
    expect(term.getAttribute('aria-invalid')).toBe('true');
    expect(el().querySelector('#glossary-term-error')?.textContent).toContain('já está no glossário');
    expect(core.calls).not.toContain('saveGlossary');
  });
});

describe('Traduções instaladas', () => {
  it('requires confirmation before restoring from the library', async () => {
    const { el, core, harness } = await setup('/library');
    core.installedTranslations = {
      installed: [{ patchId: '01JZ0000000000000000000000', name: 'Fixture PT-BR', version: '1.0.0',
        integrity: 'unchecked', canUpdate: true }],
      recoveryRequired: false, busy: false,
    };
    const panel = el().querySelector<HTMLDetailsElement>('bf-installed-translation details')!;
    panel.open = true;
    panel.dispatchEvent(new Event('toggle'));
    await settle(harness);
    expect(panel.textContent).toContain('Fixture PT-BR');
    const dialog = panel.parentElement!.querySelector<HTMLDialogElement>('dialog')!;
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event('close')); };
    button(panel, 'Atualizar tradução').click();
    await settle(harness);
    expect(dialog.open).toBe(true);
    expect(core.calls).not.toContain('updateInstalledTranslation');
    button(dialog, 'Atualizar tradução').click();
    await settle(harness);
    expect(core.calls).toContain('updateInstalledTranslation');
    expect(panel.textContent).toContain('Tradução atualizada.');

    button(panel, 'Restaurar original').click();
    await settle(harness);
    expect(core.calls).not.toContain('restoreInstalledTranslation');
    button(dialog, 'Restaurar original').click();
    await settle(harness);
    expect(core.calls).toContain('restoreInstalledTranslation');
    expect(panel.textContent).toContain('Arquivos originais restaurados.');
    expect(panel.textContent).toContain('Nenhuma tradução do Babelforge');
  });

  it('opens the exact reported row in the Editor from a report file', async () => {
    const { el, harness } = await setup('/library');
    const input = el().querySelector<HTMLInputElement>('bf-translation-report-import input')!;
    input.closest('details')!.open = true;
    const file = JSON.stringify({
      version: 1, patchId: '01JZ0000000000000000000000', segmentId: 'seg-1', kind: 'clipping',
      description: 'O texto ficou cortado na tela de opções.',
    });
    Object.defineProperty(input, 'files', { value: [{ size: file.length, text: async () => file }] });
    input.dispatchEvent(new Event('change'));
    await settle(harness);
    expect(el().textContent).toContain('O texto ficou cortado na tela de opções.');
    expect([...el().querySelectorAll('[data-segment]')].map((row) => row.getAttribute('data-segment'))).toEqual(['seg-1']);
    button(el(), 'Fechar relato').click();
    await settle(harness);
    expect(el().querySelectorAll('[data-segment]')).toHaveLength(20);
  });
});

describe('Editor', () => {
  it('reviews an unchanged target and advances within the selected source file', async () => {
    const { el, harness, wb } = await toProject();
    const [first, second, third, fourth, ...other] = wb.segments();
    const file = 'data/story/scene.json';
    wb.segments.set([
      { ...first!, file, status: 'translated', target: 'Boas-vindas, {player}!', issues: [] },
      { ...second!, file, status: 'translated', target: 'Perdeu os tokens.', issues: [
        { rule: 'protected-tokens', severity: 'error', segmentId: second!.id, message: 'Missing tokens' },
      ] },
      { ...third!, file, status: 'translated', target: 'O portão está <b>trancado</b>.', issues: [] },
      { ...fourth!, file: 'data/ui/panel.json', status: 'translated', target: 'Não devíamos estar aqui.', issues: [] },
      ...other,
    ]);
    await harness.navigateByUrl('/editor');
    await settle(harness);
    const status = el().querySelector<HTMLSelectElement>('select')!;
    status.value = 'needs-review';
    status.dispatchEvent(new Event('change'));
    const scope = el().querySelector<HTMLSelectElement>('.editor-review-tools select')!;
    scope.value = file;
    scope.dispatchEvent(new Event('change'));
    await settle(harness);
    expect(el().querySelectorAll('.review-target')).toHaveLength(2);
    expect(el().textContent).not.toContain('Perdeu os tokens.');
    const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    button(el(), 'Próximo para revisar').click();
    await nextFrame();
    expect(document.activeElement?.closest('.seg-row')?.getAttribute('data-segment')).toBe(first!.id);
    button(el(), 'Aprovar trecho').click();
    await settle(harness);
    await nextFrame();
    expect(wb.segments().find((segment) => segment.id === first!.id))
      .toMatchObject({ target: 'Boas-vindas, {player}!', status: 'reviewed' });
    expect(wb.segments().find((segment) => segment.id === fourth!.id)?.status).toBe('translated');
    expect(document.activeElement?.closest('.seg-row')?.getAttribute('data-segment')).toBe(third!.id);
  });

  it('loads the large project once and only requests the next visible page', async () => {
    const { core, wb, harness, el } = await toProject();
    core.segmentCount = 68116;
    const pages = vi.spyOn(core, 'listSegmentsPage');
    const bulk = vi.spyOn(core, 'listSegments');
    await wb.loadSegments(wb.project().data!.id);
    await harness.navigateByUrl('/editor');
    await settle(harness);
    expect(wb.totalSegments()).toBe(68116);
    expect(pages).toHaveBeenCalledTimes(1);
    button(el(), 'Próxima página').click();
    await settle(harness);
    expect(pages).toHaveBeenLastCalledWith(wb.project().data!.id, { offset: 20, limit: 20 });
    expect(wb.segments()).toHaveLength(20);
    expect(bulk).not.toHaveBeenCalled();
  });

  it('opens quality findings with the file and category preselected', async () => {
    const { harness, el, wb } = await toProject();
    const sample = wb.segments()[0]!;
    wb.segments.set([{ ...sample, category: 'menu', file: 'Menu.int', status: 'untranslated' },
      { ...sample, category: 'dialogue', file: 'Menu.int', status: 'untranslated', id: 'other' }]);
    await harness.navigateByUrl('/editor?category=menu&file=Menu.int&pending=1');
    await settle(harness);
    expect(el().querySelectorAll('[data-segment]')).toHaveLength(1);
    expect(el().querySelector('[data-segment]')?.getAttribute('data-segment')).toBe(sample.id);
  });

  it('paginates the grid, filters by status and searches', async () => {
    const { el, harness, wb } = await toProject();
    await harness.navigateByUrl('/editor');
    await settle(harness);
    expect(wb.segments().length).toBe(300);
    const rendered = el().querySelectorAll('.seg-row[aria-rowindex]').length - 1;
    expect(rendered).toBe(20);
    const next = button(el(), 'Próxima página');
    next.click();
    await settle(harness);
    expect(el().textContent).toContain('Página 2 de 15');
    expect(el().querySelector('[aria-rowindex="22"]')).not.toBeNull();

    const select = el().querySelector('select') as HTMLSelectElement;
    select.value = 'blocked';
    select.dispatchEvent(new Event('change'));
    await settle(harness);
    expect(el().textContent).toContain('Segmentos: 5 / 300');

    select.value = 'all';
    select.dispatchEvent(new Event('change'));
    const search = el().querySelector('input[type=search]') as HTMLInputElement;
    search.value = 'seg-12';
    search.dispatchEvent(new Event('input'));
    await settle(harness);
    expect(el().textContent).toContain('Segmentos: 12 / 300'.replace('12', String(wb.segments().filter((s) => s.id.includes('seg-12')).length)));
  });

  it('edits the target inline and flags a missing protected token', async () => {
    const { el, harness, wb } = await toProject();
    await harness.navigateByUrl('/editor');
    await settle(harness);
    (el().querySelectorAll('.cell-btn')[1] as HTMLButtonElement).click();
    await settle(harness);
    const input = el().querySelector('textarea.edit') as HTMLTextAreaElement;
    expect(input).toBeTruthy();
    input.value = 'Voce achou a chave.'; // perdeu os tokens de cor e %d
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle(harness);
    expect(wb.segments()[1]?.target).toBe('Voce achou a chave.');
    expect(wb.segments()[1]?.status).toBe('reviewed');
    expect(el().querySelector('.issue.sev-error')?.textContent).toContain('Token protegido alterado');
  });

  it('filters AI review warnings and applies the suggested translation', async () => {
    const { el, core, harness, wb } = await toProject();
    await harness.navigateByUrl('/editor');
    await settle(harness);
    const original = wb.segments()[0]!;
    wb.segments.update(([first, ...rest]) => [{
      ...first!, issues: [{ rule: 'ai-review', severity: 'warning', segmentId: original.id,
        message: 'Use um cumprimento mais natural.', suggestion: 'Que bom ver você, {player}!' }],
    }, ...rest]);
    await settle(harness);
    const filter = el().querySelector<HTMLSelectElement>('select')!;
    filter.value = 'ai-review';
    filter.dispatchEvent(new Event('change'));
    await settle(harness);
    expect(el().textContent).toContain('Use um cumprimento mais natural.');
    button(el(), 'Aplicar sugestão').click();
    await settle(harness);
    expect(core.calls).toContain('updateSegment');
    expect(wb.segments()[0]?.target).toBe('Que bom ver você, {player}!');
    expect(el().textContent).not.toContain('Aplicar sugestão');
  });

  it('highlights protected tokens in the source column', async () => {
    const { el, harness } = await toProject();
    await harness.navigateByUrl('/editor');
    await settle(harness);
    expect(el().querySelector('.cell-src .tok')?.textContent).toBe('{player}');
  });

  it('shows an empty state without a project', async () => {
    const { el } = await setup('/editor');
    expect(el().textContent).toContain('Sem projeto aberto');
  });
});

describe('Exportar instalador', () => {
  it('builds with CC-BY-4.0 by default and shows the .exe path', async () => {
    const { el, harness } = await toProject();
    await harness.navigateByUrl('/export');
    await settle(harness);
    expect((el().querySelector('#ex-license') as HTMLSelectElement).value).toBe('CC-BY-4.0');
    button(el(), 'Gerar instalador').click();
    await settle(harness);
    expect(el().querySelector('[data-testid=installer-path]')?.textContent).toContain('installer-mock.exe');
  });

  it('builds the test installer independently from the release', async () => {
    const { el, core, harness } = await toProject();
    await harness.navigateByUrl('/export');
    await settle(harness);
    const validate = vi.spyOn(core, 'validate');
    const test = vi.spyOn(core, 'buildTestPatch');
    const trigger = button(el(), 'Gerar instalador de teste');
    trigger.closest('details')!.open = true;
    trigger.click();
    await settle(harness);
    expect(test).toHaveBeenCalledWith(expect.any(String), expect.any(String), 'menu');
    expect(validate).not.toHaveBeenCalled();
    expect(el().textContent).toContain('TEST.exe');
  });

  it('links an incompatible segment before asking for a folder or building a patch', async () => {
    const { el, harness, core, wb } = await toProject();
    const segment = wb.segments()[0]!;
    const pickFolder = vi.spyOn(core, 'pickFolder');
    const build = vi.spyOn(core, 'buildInstaller');
    vi.spyOn(core, 'validate').mockResolvedValue([{
      rule: 'encoding', severity: 'error', segmentId: segment.id, message: 'windows-1252 U+1F3AE',
    }]);
    await harness.navigateByUrl('/export');
    await settle(harness);
    button(el(), 'Gerar instalador').click();
    await settle(harness);
    expect(pickFolder).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
    const link = el().querySelector<HTMLAnchorElement>('.panel.danger a')!;
    expect(link.textContent).toBe(segment.id);
    expect(el().querySelector('.panel.danger')?.textContent).toContain('U+1F3AE');
    await harness.navigateByUrl(link.getAttribute('href')!);
    await settle(harness);
    expect(el().querySelector<HTMLInputElement>('input[type=search]')?.value).toBe(segment.id);
  });

  it('shows a translated error when the build fails', async () => {
    const { el, harness, core } = await toProject();
    await harness.navigateByUrl('/export');
    await settle(harness);
    core.failNext = { code: 'INSTALLER_FAILED', message: 'x' };
    button(el(), 'Gerar instalador').click();
    await settle(harness);
    expect(el().querySelector('[role=alert]')?.textContent).toContain('Falha ao gerar o instalador');
  });
});

describe('Logs', () => {
  it('streams pipeline events and filters by level', async () => {
    const { el, harness, core } = await setup('/logs');
    expect(el().textContent).toContain('Sem eventos ainda');
    core.emit({ type: 'job.started', jobId: 'j9', kind: 'translate' });
    core.emit({ type: 'job.progress', jobId: 'j9', progress: 0.4 });
    core.emit({ type: 'job.finished', jobId: 'j9', ok: false, error: { code: 'PROVIDER_UNAVAILABLE', message: 'x' } });
    await settle(harness);
    expect(el().querySelectorAll('[role="log"] > ol.log > li').length).toBe(3);
    expect(el().textContent).toContain('Job j9: 40%.');

    const select = el().querySelector('select') as HTMLSelectElement;
    select.value = 'error';
    select.dispatchEvent(new Event('change'));
    await settle(harness);
    expect(el().querySelectorAll('ol.log li').length).toBe(1);
    expect(el().textContent).toContain('PROVIDER_UNAVAILABLE');
  });
});

describe('i18n das telas', () => {
  it('has the same keys in PT-BR and EN', () => {
    const pt = Object.keys(DICTIONARY['pt-BR']).sort();
    const en = Object.keys(DICTIONARY.en).sort();
    expect(en).toEqual(pt);
  });

  it('has an error message for every BfErrorCode', () => {
    const codes = ['GAME_NOT_FOUND', 'ENGINE_UNKNOWN', 'ADAPTER_UNAVAILABLE', 'PROTECTED_ENCRYPTED', 'PROTECTED_ANTICHEAT', 'PROTECTED_SIGNED', 'SOURCE_HASH_MISMATCH', 'WORKSPACE_MISSING', 'VALIDATION_FAILED', 'PROVIDER_UNAVAILABLE', 'PROVIDER_RATE_LIMIT', 'BUDGET_EXCEEDED', 'BUILD_FAILED', 'VERIFY_FAILED', 'PATCH_TEST_FAILED', 'INSTALLER_FAILED', 'SIDECAR_FAILED', 'CANCELLED', 'UNKNOWN'];
    const i18n = TestBed.inject(I18nService);
    for (const lang of ['pt-BR', 'en'] as const) {
      i18n.setLang(lang);
      for (const c of codes) expect(i18n.t(`error.${c}`)).not.toBe(`error.${c}`);
    }
  });

  it('renders the library in English', async () => {
    const { el, harness } = await setup('/library');
    TestBed.inject(I18nService).setLang('en');
    await settle(harness);
    expect(el().textContent).toContain('View report');
  });
});

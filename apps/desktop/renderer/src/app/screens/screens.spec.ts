import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../app.routes';
import { CoreService } from '../core/core.service';
import { MockCoreService } from '../core/mock-core.service';
import { Workbench } from '../core/workbench.service';
import { DICTIONARY, I18nService } from '../i18n.service';

async function setup(url: string) {
  TestBed.configureTestingModule({
    providers: [provideRouter(routes), { provide: CoreService, useClass: MockCoreService }],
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
  const b = [...el.querySelectorAll('button, a.btn')].find((x) => x.textContent?.trim() === text);
  if (!b) throw new Error(`button not found: ${text}`);
  return b as HTMLButtonElement;
}

/** Biblioteca -> Relatório -> Projeto pelo caminho feliz. */
async function toProject(url = '/library') {
  const ctx = await setup(url);
  button(ctx.el(), 'Ver relatório').click();
  await settle(ctx.harness);
  button(ctx.el(), 'Criar projeto').click();
  await settle(ctx.harness);
  return ctx;
}

describe('Biblioteca', () => {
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
    TestBed.configureTestingModule({ providers: [provideRouter(routes), { provide: CoreService, useClass: MockCoreService }] });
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
  it('shows evidence, adapter and strategy, and enables project creation', async () => {
    const { el, harness } = await setup('/library');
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
    expect(el().textContent).toContain('Fixture Quest PT-BR');
    expect(el().textContent).toContain('en');
    expect(el().textContent).toContain('Ollama');
    expect(button(el(), 'Traduzir').closest('.project-ai')).toBeTruthy();
    expect(el().querySelector('.project-total')?.textContent).toContain('trechos traduzidos ou revisados');
  });

  it('tracks job progress from events, pauses, resumes and cancels', async () => {
    const { el, core, harness, wb } = await toProject();
    button(el(), 'Traduzir').click();
    await settle(harness);
    core.emit({ type: 'job.started', jobId: 'job-1', kind: 'translate' });
    core.emit({ type: 'job.progress', jobId: 'job-1', progress: 0.5 });
    core.emit({ type: 'batch.done', jobId: 'job-1', batchId: 'b1', usage: { inputTokens: 10, outputTokens: 5 } });
    await settle(harness);
    const bar = el().querySelector('[role=progressbar]');
    expect(bar?.getAttribute('aria-valuenow')).toBe('50');
    expect(el().textContent).toContain('10 / 5');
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

describe('Editor', () => {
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
    expect(el().querySelectorAll('ol.log li').length).toBe(3);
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

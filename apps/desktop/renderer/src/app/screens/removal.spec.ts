import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { vi } from 'vitest';
import { routes } from '../app.routes';
import { CoreService, type GameRemovalInfo } from '../core/core.service';
import { MockCoreService } from '../core/mock-core.service';
import { Workbench } from '../core/workbench.service';

async function setup(url: string) {
  TestBed.configureTestingModule({
    providers: [provideRouter(routes), { provide: CoreService, useClass: MockCoreService }],
  });
  const core = TestBed.inject(CoreService) as MockCoreService;
  const wb = TestBed.inject(Workbench);
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  await settle(harness);
  // Função: a rota troca o componente após navegar, então o elemento precisa ser lido de novo.
  return { core, wb, harness, el: () => harness.routeNativeElement as HTMLElement };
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

/** Botão dentro do card do jogo com o título dado (os cards têm mais de um botão). */
function cardButton(el: HTMLElement, title: string, text: string): HTMLButtonElement {
  const card = [...el.querySelectorAll('li.card')].find((li) => li.querySelector('.game-top h2')?.textContent?.trim() === title);
  if (!card) throw new Error(`card not found: ${title}`);
  const b = [...card.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') ?? x.textContent?.trim())?.startsWith(text));
  if (!b) throw new Error(`button not found in ${title}: ${text}`);
  return b as HTMLButtonElement;
}

function findButton(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...el.querySelectorAll('button')].find((x) => x.textContent?.trim() === text) as HTMLButtonElement | undefined;
}

function cardTitles(el: HTMLElement): string[] {
  return [...el.querySelectorAll('li.card .game-top h2')].map((h) => h.textContent?.trim() ?? '');
}

// jsdom não implementa <dialog>.showModal/close; a Electron/Chromium sim.
if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.close) {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
}

describe('Remoção da biblioteca', () => {
  it('removes a game keeping translations, shows the notice and restores it with Desfazer', async () => {
    const { el, core, harness } = await setup('/library');
    cardButton(el(), 'Fixture Quest', 'Remover da biblioteca').click();
    await settle(harness);

    expect(el().textContent).toContain('continua instalada no jogo');
    expect(button(el(), 'Remover e manter traduções')).toBeTruthy();
    expect(el().querySelector('dialog[open] input[type=radio]:checked')).toBeTruthy();

    button(el(), 'Remover e manter traduções').click();
    await settle(harness);

    expect(cardTitles(el())).toEqual(['Iron Orchard']);
    expect(el().querySelector('[role=status]')?.textContent).toContain('Fixture Quest foi removido da biblioteca.');
    expect(button(el(), 'Desfazer')).toBeTruthy();

    button(el(), 'Desfazer').click();
    await settle(harness);

    expect(core.calls).toContain('restoreGame');
    expect(cardTitles(el())).toContain('Fixture Quest');
    expect(el().querySelectorAll('li.card').length).toBe(2);
  });

  it('removes and deletes translations after confirmation, without offering Desfazer', async () => {
    const { el, core, harness } = await setup('/library');
    cardButton(el(), 'Fixture Quest', 'Remover da biblioteca').click();
    await settle(harness);

    const choices = el().querySelectorAll<HTMLInputElement>('dialog[open] input[type=radio]');
    choices[1]?.click();
    await settle(harness);
    const dialog = el().querySelector('dialog[open]') as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('Fixture PT-BR');

    button(el(), 'Apagar traduções e remover').click();
    await settle(harness);

    expect(core.calls).toContain('removeGame');
    expect(cardTitles(el())).toEqual(['Iron Orchard']);
    expect(el().querySelector('[role=status]')?.textContent).toContain('Fixture Quest foi removido da biblioteca.');
    expect(findButton(el(), 'Desfazer')).toBeUndefined();
  });

  it('does not offer "Remover e apagar traduções" for a game without project', async () => {
    const { el, harness } = await setup('/library');
    cardButton(el(), 'Iron Orchard', 'Remover da biblioteca').click();
    await settle(harness);

    expect(el().querySelectorAll('dialog[open] input[type=radio]').length).toBe(0);
    expect(el().textContent).not.toContain('continua instalada no jogo');
  });

  it('blocks removal while a translation job is running', async () => {
    const { el, core, harness } = await setup('/library');
    const running: GameRemovalInfo = {
      gameId: 'steam:1000001',
      title: 'Fixture Quest',
      hasProject: true,
      projectName: 'Fixture PT-BR',
      patchInstalled: true,
      jobRunning: true,
    };
    vi.spyOn(core, 'removeGamePreview').mockResolvedValue(running);

    cardButton(el(), 'Fixture Quest', 'Remover da biblioteca').click();
    await settle(harness);

    expect(el().textContent).toContain('Há uma tradução em andamento neste jogo.');
    expect(button(el(), 'Remover e manter traduções').disabled).toBe(true);
    expect(el().querySelector('dialog[open] fieldset[disabled]')).toBeTruthy();
    expect(core.calls).not.toContain('removeGame');
  });

  it('shows the unsupported state for a blocked game without "Tentar de novo"', async () => {
    const { el, harness } = await setup('/library');
    cardButton(el(), 'Iron Orchard', 'Ver relatório').click();
    await settle(harness);

    expect(el().textContent).toContain('Este jogo ainda não é suportado');
    expect(el().textContent).toContain('O jogo usa anticheat');
    expect(findButton(el(), 'Tentar de novo')).toBeUndefined();
  });

  it('shows the unsupported state when inspect fails with ENGINE_UNKNOWN', async () => {
    const { el, core, harness, wb } = await setup('/library');
    // Sem o cache de resumo, o relatório precisa chamar o core (e é ele que falha).
    wb.summaries.set({});
    core.failNext = { code: 'ENGINE_UNKNOWN', message: 'x' };
    cardButton(el(), 'Fixture Quest', 'Ver relatório').click();
    await settle(harness);

    expect(el().textContent).toContain('Este jogo ainda não é suportado');
    expect(el().textContent).toContain('Não reconhecemos a engine deste jogo.');
    expect(findButton(el(), 'Tentar de novo')).toBeUndefined();
  });
});

describe('Logs agrupados', () => {
  it('groups identical consecutive lines with the translated error and code', async () => {
    const { el, wb, harness } = await setup('/logs');
    for (let i = 0; i < 3; i++) wb.log('error', 'log.error', { code: 'ENGINE_UNKNOWN' });
    await settle(harness);

    const lines = el().querySelectorAll('ol.log li');
    expect(lines.length).toBe(1);
    expect(lines[0]?.textContent).toContain('Não reconhecemos a engine');
    expect(lines[0]?.textContent).toContain('ENGINE_UNKNOWN');
    expect(lines[0]?.textContent).toContain('×3');
  });
});

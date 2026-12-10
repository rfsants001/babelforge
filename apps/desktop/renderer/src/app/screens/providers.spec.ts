import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../app.routes';
import { CoreService } from '../core/core.service';
import { MockCoreService } from '../core/mock-core.service';

async function setup(url = '/providers') {
  TestBed.configureTestingModule({ providers: [provideRouter(routes), { provide: CoreService, useClass: MockCoreService }] });
  const core = TestBed.inject(CoreService) as MockCoreService;
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  await settle(harness);
  return { core, harness, el: () => harness.routeNativeElement as HTMLElement };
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

function radio(el: HTMLElement, value: string): HTMLInputElement {
  return el.querySelector(`input[type=radio][value=${value}]`) as HTMLInputElement;
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

describe('IA de tradução', () => {
  it('finds Ollama models and saves the selected one on confirmation', async () => {
    const { core, harness, el } = await setup();
    const save = vi.spyOn(core, 'saveAiSettings');
    button(el(), 'Configuração automática').click();
    await settle(harness);
    expect(save).not.toHaveBeenCalled();
    const model = el().querySelector<HTMLSelectElement>('#quick-default-model')!;
    model.value = 'llama3.1:8b';
    button(el(), 'Usar Ollama').click();
    await settle(harness);
    expect(save).toHaveBeenCalledWith({
      endpoint: { baseUrl: 'http://localhost:11434/v1', model: 'llama3.1:8b' }, defaultProvider: 'openai-compatible',
    });
    expect(el().textContent).toContain('Ollama configurado.');
  });

  it('shows installation and login steps when no provider was found', async () => {
    const { core, harness, el } = await setup();
    vi.spyOn(core, 'listModels').mockRejectedValue(new Error('offline'));
    core.providerState = 'unreachable';
    button(el(), 'Configuração automática').click();
    await settle(harness);
    const setupText = el().querySelector('bf-quick-ai-setup')?.textContent;
    expect(setupText).toContain('Instale ou abra o Ollama');
    expect(setupText).toContain('codex login');
    expect(setupText).toContain('claude auth login');
    expect(core.calls).not.toContain('saveAiSettings');
  });

  it('chooses Ollama, fetches models and saves the endpoint', async () => {
    const { core, harness, el } = await setup();
    expect(radio(el(), 'local').checked).toBe(true);
    expect((button(el(), 'Salvar')).disabled).toBe(true);
    button(el(), 'Buscar modelos').click();
    await settle(harness);
    expect(core.calls).toContain('listModels');
    const select = el().querySelector('#ai-model-select') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toContain('qwen2.5:7b');
    select.value = 'qwen2.5:7b';
    select.dispatchEvent(new Event('change'));
    await settle(harness);
    button(el(), 'Salvar').click();
    await settle(harness);
    expect(core.ai.endpoint).toMatchObject({ baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' });
    expect(core.ai.defaultProvider).toBe('openai-compatible');
    expect(el().querySelector('[role=status].result')?.textContent).toContain('IA pronta');
  });

  it('chooses Claude Code and saves only the default provider', async () => {
    const { core, harness, el } = await setup();
    radio(el(), 'claude-code').click();
    await settle(harness);
    expect(el().textContent).toContain('nunca pede sua senha');
    button(el(), 'Salvar').click();
    await settle(harness);
    expect(core.ai.defaultProvider).toBe('claude-code');
    expect(core.ai.endpoint).toBeNull();
  });

  it('saves a Codex model independently of the Claude model', async () => {
    const { core, harness, el } = await setup();
    core.ai.cliModels = { 'claude-code': 'sonnet' };
    radio(el(), 'codex').click();
    await settle(harness);
    type(el().querySelector('#ai-cli-model') as HTMLInputElement, 'gpt-test');
    button(el(), 'Salvar').click();
    await settle(harness);
    expect(core.ai.cliModels).toEqual({ codex: 'gpt-test', 'claude-code': 'sonnet' });
    expect(core.ai.defaultProvider).toBe('codex');
  });

  it('saves a cloud key, never shows it, and can remove it', async () => {
    const { core, harness, el } = await setup();
    radio(el(), 'cloud').click();
    await settle(harness);
    type(el().querySelector('#ai-url') as HTMLInputElement, 'https://api.example.com/v1');
    type(el().querySelector('#ai-model-cloud') as HTMLInputElement, 'gpt-x');
    type(el().querySelector('#ai-key') as HTMLInputElement, 'sk-SECRET-123');
    await settle(harness);
    expect(el().textContent).toContain('vão sair do seu PC');
    button(el(), 'Salvar').click();
    await settle(harness);
    expect(core.ai.endpoint?.hasApiKey).toBe(true);
    expect(el().textContent).toContain('Chave salva');
    expect(el().innerHTML).not.toContain('SECRET');
    expect((el().querySelector('#ai-key') as HTMLInputElement).value).toBe('');
    button(el(), 'Remover chave').click();
    await settle(harness);
    expect(core.ai.endpoint?.hasApiKey).toBe(false);
    expect(el().textContent).not.toContain('Chave salva');
  });

  it('hides the key field when secrets cannot be stored', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter(routes), { provide: CoreService, useClass: MockCoreService }] });
    (TestBed.inject(CoreService) as MockCoreService).ai.canStoreSecrets = false;
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/providers');
    await settle(harness);
    const el = harness.routeNativeElement as HTMLElement;
    radio(el, 'cloud').click();
    await settle(harness);
    expect(el.querySelector('#ai-key')).toBeNull();
    expect(el.textContent).toContain('não guarda chaves');
  });

  it('shows a how-to when the models cannot be listed', async () => {
    const { core, harness, el } = await setup();
    core.failNext = { code: 'PROVIDER_UNAVAILABLE', message: 'x' };
    button(el(), 'Buscar modelos').click();
    await settle(harness);
    expect(el().querySelector('.howto')?.textContent).toContain('ollama pull qwen2.5:7b');
  });
});

describe('Painel de IA do projeto', () => {
  it('uses a detected CLI for the project after login confirmation', async () => {
    const { core, harness, el } = await setup('/library');
    core.ai.defaultProvider = 'ollama';
    vi.spyOn(core, 'providerStatus').mockImplementation(async (providerId) => ({
      providerId, status: providerId === 'codex' ? 'ready' : 'unreachable',
    }));
    const update = vi.spyOn(core, 'updateProjectSettings');
    button(el(), 'Ver relatório').click();
    await settle(harness);
    button(el(), 'Abrir projeto').click();
    await settle(harness);
    button(el(), 'Configuração automática').click();
    await settle(harness);
    expect(update).not.toHaveBeenCalled();
    button(el(), 'Já fiz login. Usar Codex').click();
    await settle(harness);
    expect(update).toHaveBeenCalledWith(expect.any(String), { translator: 'codex' });
    expect(core.ai.defaultProvider).toBe('ollama');
    expect(el().querySelector('#provider-readiness')?.textContent).toContain('IA pronta');
  });

  it('switches the project translator', async () => {
    const { core, harness, el } = await setup('/library');
    button(el(), 'Ver relatório').click();
    await settle(harness);
    button(el(), 'Abrir projeto').click();
    await settle(harness);
    expect(el().querySelector('a[href="/providers"]')?.textContent).toContain('Configurar IA');
    const select = el().querySelector('#project-translator') as HTMLSelectElement;
    select.value = 'codex';
    select.dispatchEvent(new Event('change'));
    await settle(harness);
    const spy = vi.spyOn(core, 'updateProjectSettings');
    button(el(), 'Trocar IA').click();
    await settle(harness);
    expect(spy).toHaveBeenCalledWith(expect.any(String), { translator: 'codex' });
    expect(el().querySelector('#h-ai')?.parentElement?.textContent).toContain('Codex');
  });
});

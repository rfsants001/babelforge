import { Component, computed, inject, signal } from '@angular/core';
import type { AiSettingsView } from '../core/core.service';
import { BfFailure, CoreService } from '../core/core.service';
import type { ErrorKey } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { OLLAMA_URL, QuickAiSetup } from '../ui/quick-ai-setup';

type CliChoice = 'claude-code' | 'codex';
type Choice = 'local' | CliChoice | 'cloud';

const PRESETS = [
  { id: 'ollama', url: OLLAMA_URL },
  { id: 'lmstudio', url: 'http://localhost:1234/v1' },
] as const;

const LOCAL_URL = /^https?:\/\/(localhost|127\.|192\.168\.|10\.|\[::1\])/i;

@Component({
  selector: 'bf-providers',
  imports: [QuickAiSetup],
  template: `
    <header class="page-head work-header">
      <div>
        <h1 tabindex="-1">{{ i18n.t('ai.title') }}</h1>
        <p class="sub">{{ i18n.t('ai.intro') }}</p>
      </div>
    </header>

    @if (!loaded()) {
      <p class="providers-message" role="status">{{ i18n.t('ai.loading') }}</p>
      @if (loadError(); as code) {
        <p class="reason providers-message" role="alert">{{ i18n.t('error.' + code) }}</p>
      }
    } @else {
      @if (view(); as settings) {
        <div class="providers-panel quick-panel">
          <bf-quick-ai-setup [settings]="settings" [disabled]="saving() || testing() || fetching()"
                             (applyingChange)="quickApplying.set($event)" (configured)="load()" />
        </div>
      }
      <form class="panel providers-panel" (submit)="$event.preventDefault(); save()">
        <fieldset class="choices" [disabled]="quickApplying()">
          <legend><h2>{{ i18n.t('ai.choose') }}</h2></legend>

          <label class="choice">
            <input type="radio" name="ai-choice" value="local" [checked]="choice() === 'local'" (change)="choice.set('local')" />
            <span><strong>{{ i18n.t('ai.local.title') }}</strong><br /><span class="dim">{{ i18n.t('ai.local.hint') }}</span></span>
          </label>
          @if (choice() === 'local') {
            <div class="sub-fields">
              <div class="field">
                <label for="ai-preset">{{ i18n.t('ai.preset') }}</label>
                <select id="ai-preset" class="input" (change)="onPreset($any($event.target).value)">
                  @for (p of presets; track p.id) {
                    <option [value]="p.id" [selected]="p.id === preset()">{{ i18n.t('ai.preset.' + p.id) }}</option>
                  }
                </select>
              </div>
              <div class="cta-row">
                <button type="button" class="btn" [disabled]="fetching()" (click)="fetchModels()">{{ i18n.t(fetching() ? 'ai.fetching' : 'ai.fetchModels') }}</button>
              </div>
              <div role="status" aria-live="polite">
                @if (models().length) {
                  <p>{{ i18n.t('ai.models.found', { count: models().length }) }}</p>
                } @else if (modelsFetched() && !modelsFailed()) {
                  <p>{{ i18n.t('ai.models.none') }}</p>
                }
              </div>
              @if (modelsFailed()) {
                <div class="howto" role="alert">
                  <p><strong>{{ i18n.t('ai.howto.title') }}</strong></p>
                  <ol>
                    <li>{{ i18n.t('ai.howto.1') }}</li>
                    <li>{{ i18n.t('ai.howto.2') }} <code>ollama pull qwen2.5:7b</code></li>
                    <li>{{ i18n.t('ai.howto.3') }}</li>
                  </ol>
                </div>
              }
              @if (models().length) {
                <div class="field">
                  <label for="ai-model-select">{{ i18n.t('ai.models.pick') }}</label>
                  <select id="ai-model-select" class="input" (change)="model.set($any($event.target).value)">
                    <option value="" [selected]="!models().includes(model())"></option>
                    @for (m of models(); track m) {
                      <option [value]="m" [selected]="m === model()">{{ m }}</option>
                    }
                  </select>
                </div>
              }
              <div class="field">
                <label for="ai-model-local">{{ i18n.t('ai.model') }}</label>
                <input id="ai-model-local" class="input" list="ai-model-list" autocomplete="off" aria-describedby="ai-model-hint" [value]="model()" (input)="model.set($any($event.target).value)" />
                <datalist id="ai-model-list">
                  @for (m of models(); track m) {
                    <option [value]="m"></option>
                  }
                </datalist>
                <p class="dim" id="ai-model-hint">{{ i18n.t('ai.model.hint') }}</p>
              </div>
            </div>
          }

          <label class="choice">
            <input type="radio" name="ai-choice" value="claude-code" [checked]="choice() === 'claude-code'" (change)="choice.set('claude-code')" />
            <span><strong>{{ i18n.t('ai.claude.title') }}</strong></span>
          </label>
          <label class="choice">
            <input type="radio" name="ai-choice" value="codex" [checked]="choice() === 'codex'" (change)="choice.set('codex')" />
            <span><strong>{{ i18n.t('ai.codex.title') }}</strong></span>
          </label>
          @if (cliChoice(); as cli) {
            <div class="sub-fields">
              <p class="dim">{{ i18n.t('ai.cli.note') }}</p>
              <div class="field">
                <label for="ai-cli-model">{{ i18n.t('ai.model') }}</label>
                <input id="ai-cli-model" class="input" autocomplete="off" maxlength="120"
                       [attr.list]="cli === 'claude-code' ? 'claude-model-aliases' : null"
                       [value]="cliModels()[cli]" [placeholder]="i18n.t('ai.cli.defaultModel')"
                       aria-describedby="ai-cli-model-hint"
                       (input)="setCliModel(cli, $any($event.target).value)" />
                <datalist id="claude-model-aliases">
                  <option value="sonnet"></option><option value="haiku"></option><option value="opus"></option>
                </datalist>
                <p class="dim" id="ai-cli-model-hint">{{ i18n.t('ai.cli.modelHint') }}</p>
              </div>
            </div>
          }

          <label class="choice">
            <input type="radio" name="ai-choice" value="cloud" [checked]="choice() === 'cloud'" (change)="choice.set('cloud')" />
            <span><strong>{{ i18n.t('ai.cloud.title') }}</strong><br /><span class="dim">{{ i18n.t('ai.cloud.hint') }}</span></span>
          </label>
          @if (choice() === 'cloud') {
            <div class="sub-fields">
              <div class="field">
                <label for="ai-url">{{ i18n.t('ai.url') }}</label>
                <input id="ai-url" class="input" type="url" autocomplete="off" [value]="cloudUrl()" [attr.aria-invalid]="cloudUrl() && !urlValid() || null"
                       [attr.aria-describedby]="cloudUrl() && !urlValid() ? 'ai-url-error' : null" (input)="cloudUrl.set($any($event.target).value)" />
                @if (cloudUrl() && !urlValid()) {
                  <p class="reason" id="ai-url-error" role="alert">{{ i18n.t('ai.url.invalid') }}</p>
                }
              </div>
              @if (urlValid() && !isLocalUrl()) {
                <p class="reason" role="status">{{ i18n.t('ai.remote.warn') }}</p>
              }
              <div class="field">
                <label for="ai-model-cloud">{{ i18n.t('ai.model') }}</label>
                <input id="ai-model-cloud" class="input" autocomplete="off" [value]="model()" (input)="model.set($any($event.target).value)" />
              </div>
              @if (view()?.canStoreSecrets) {
                <div class="field">
                  <label for="ai-key">{{ i18n.t('ai.key') }}</label>
                  <input id="ai-key" class="input" autocomplete="off" [type]="showKey() ? 'text' : 'password'" [value]="apiKey()" aria-describedby="ai-key-hint" (input)="apiKey.set($any($event.target).value)" />
                  <div class="cta-row">
                    <button type="button" class="btn" [attr.aria-pressed]="showKey()" (click)="showKey.set(!showKey())">{{ i18n.t(showKey() ? 'ai.key.hide' : 'ai.key.show') }}</button>
                    @if (view()?.endpoint?.hasApiKey) {
                      <button type="button" class="btn danger" [disabled]="saving()" (click)="removeKey()">{{ i18n.t('ai.key.remove') }}</button>
                    }
                  </div>
                  <div id="ai-key-hint">
                    @if (view()?.endpoint?.hasApiKey) {
                      <p><strong>{{ i18n.t('ai.key.saved') }}</strong> <span class="dim">{{ i18n.t('ai.key.replace') }}</span></p>
                    }
                    <p class="dim">{{ i18n.t('ai.key.urlWarn') }}</p>
                  </div>
                </div>
              } @else {
                <p class="dim">{{ i18n.t('ai.key.noStore') }}</p>
              }
            </div>
          }
        </fieldset>

        <div class="cta-row">
          <button type="submit" class="btn primary" [disabled]="!valid() || saving() || quickApplying()">{{ i18n.t(saving() ? 'ai.saving' : 'ai.save') }}</button>
          <button type="button" class="btn" [disabled]="testing() || saving() || quickApplying()" (click)="check()">{{ i18n.t(testing() ? 'ai.testing' : 'ai.test') }}</button>
        </div>
        @if (view()?.defaultProvider === 'codex' || view()?.defaultProvider === 'claude-code') {
          <details>
            <summary>{{ i18n.t('meter.probe') }}</summary>
            <p class="dim">{{ i18n.t('meter.probeNote', { name: view()?.defaultProvider ?? '' }) }}</p>
            <button type="button" class="btn" [disabled]="testing() || saving() || quickApplying()" (click)="check(true)">{{ i18n.t('meter.probeAction') }}</button>
          </details>
        }
        <div role="status" aria-live="polite" class="result">
          @if (message(); as m) {
            <p>{{ m }}</p>
          }
        </div>
        @if (error(); as code) {
          <p class="reason" role="alert">{{ i18n.t('error.' + code) }}</p>
        }
      </form>
    }
  `,
  styles: `
    fieldset { border: 0; margin: 0; padding: 0; display: grid; gap: 12px; min-width: 0; }
    legend { padding: 0; }
    legend h2 { margin: 0 0 12px; }
    .providers-panel, .providers-message { margin-inline: var(--bf-page-inset); }
    .quick-panel { margin-block-end: 16px; overflow-wrap: anywhere; }
    .providers-panel { max-width: 60rem; }
    .choice {
      display: flex;
      gap: 12px;
      align-items: flex-start;
      padding: 12px 14px;
      min-height: 44px;
      background: var(--bf-bg);
      border: 1px solid var(--bf-border);
      border-radius: var(--bf-radius);
      cursor: pointer;
    }
    .choice:hover { border-color: var(--bf-control); }
    .choice:has(:checked) { border-color: var(--bf-accent); background: #34291e; }
    .choice:focus-within { outline: 2px solid var(--bf-accent-hot); outline-offset: 2px; }
    .choice input { margin-top: 4px; }
    .sub-fields { display: grid; gap: 16px; margin-inline-start: clamp(4px, 2vw, 24px); max-width: 40rem; }
    .sub-fields .cta-row { margin-block: 0; }
    p { margin: 0; }
    .howto ol { margin: 4px 0 0; padding-inline-start: 20px; }
    form { display: grid; gap: 14px; }
  `,
})
export class Providers {
  private readonly core = inject(CoreService);
  protected readonly i18n = inject(I18nService);
  protected readonly presets = PRESETS;

  protected readonly view = signal<AiSettingsView | null>(null);
  protected readonly loaded = signal(false);
  protected readonly loadError = signal<ErrorKey | null>(null);
  protected readonly choice = signal<Choice>('local');
  protected readonly preset = signal<string>('ollama');
  protected readonly cloudUrl = signal('');
  protected readonly model = signal('');
  protected readonly cliModels = signal<Record<CliChoice, string>>({ codex: '', 'claude-code': '' });
  protected readonly cliChoice = computed(() => {
    const choice = this.choice();
    return choice === 'codex' || choice === 'claude-code' ? choice : null;
  });
  protected readonly apiKey = signal('');
  protected readonly showKey = signal(false);
  protected readonly models = signal<string[]>([]);
  protected readonly fetching = signal(false);
  protected readonly modelsFetched = signal(false);
  protected readonly modelsFailed = signal(false);
  protected readonly saving = signal(false);
  protected readonly quickApplying = signal(false);
  protected readonly testing = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal<ErrorKey | null>(null);

  protected readonly baseUrl = computed(() => (this.choice() === 'local' ? (PRESETS.find((p) => p.id === this.preset())?.url ?? PRESETS[0].url) : this.cloudUrl().trim()));
  protected readonly urlValid = computed(() => {
    try {
      const url = new URL(this.cloudUrl().trim());
      return !url.username && !url.password && !url.search && !url.hash && (url.protocol === 'https:'
        || (url.protocol === 'http:' && /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(url.hostname)));
    } catch { return false; }
  });
  protected readonly isLocalUrl = computed(() => LOCAL_URL.test(this.cloudUrl().trim()));
  protected readonly isEndpoint = computed(() => this.choice() === 'local' || this.choice() === 'cloud');
  protected readonly valid = computed(() => !this.isEndpoint() || (this.model().trim() !== '' && (this.choice() === 'local' || this.urlValid())));

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    try {
      const view = await this.core.aiSettings();
      this.view.set(view);
      this.cliModels.set({ codex: view.cliModels?.codex ?? '', 'claude-code': view.cliModels?.['claude-code'] ?? '' });
      const ep = view.endpoint;
      if (ep) {
        this.model.set(ep.model);
        const match = PRESETS.find((p) => p.url === ep.baseUrl);
        if (match) this.preset.set(match.id);
        else this.cloudUrl.set(ep.baseUrl);
      }
      const def = view.defaultProvider;
      if (def === 'claude-code' || def === 'codex') this.choice.set(def);
      else if (ep && !PRESETS.some((p) => p.url === ep.baseUrl)) this.choice.set('cloud');
      else this.choice.set('local');
      this.loaded.set(true);
    } catch (e) {
      this.loadError.set(this.code(e));
    }
  }

  private code(e: unknown): ErrorKey {
    return e instanceof BfFailure ? e.error.code : 'UNKNOWN';
  }

  protected setCliModel(cli: CliChoice, model: string): void {
    this.cliModels.update((models) => ({ ...models, [cli]: model }));
  }

  protected onPreset(id: string): void {
    this.preset.set(id);
    this.models.set([]);
    this.modelsFetched.set(false);
    this.modelsFailed.set(false);
  }

  protected async fetchModels(): Promise<void> {
    this.fetching.set(true);
    this.modelsFailed.set(false);
    this.error.set(null);
    try {
      const list = await this.core.listModels(this.baseUrl());
      this.models.set(list);
      if (list.length && !this.model()) this.model.set(list[0] ?? '');
    } catch {
      this.models.set([]);
      this.modelsFailed.set(true);
    } finally {
      this.modelsFetched.set(true);
      this.fetching.set(false);
    }
  }

  private providerId(): string {
    const c = this.choice();
    return c === 'local' || c === 'cloud' ? 'openai-compatible' : c;
  }

  protected async save(): Promise<void> {
    if (!this.valid() || this.saving()) return;
    this.saving.set(true);
    this.message.set('');
    this.error.set(null);
    try {
      const key = this.apiKey();
      const endpoint = this.isEndpoint()
        ? { baseUrl: this.baseUrl(), model: this.model().trim(), ...(this.choice() === 'cloud' && key && this.view()?.canStoreSecrets ? { apiKey: key } : {}) }
        : undefined;
      const cli = this.cliChoice();
      const view = await this.core.saveAiSettings({
        ...(endpoint ? { endpoint } : {}),
        ...(cli ? { cliModels: { [cli]: this.cliModels()[cli].trim() || null } } : {}),
        defaultProvider: this.providerId(),
      });
      this.view.set(view);
      this.apiKey.set('');
      await this.runCheck(this.i18n.t('ai.saved') + ' ');
    } catch (e) {
      this.error.set(this.code(e));
    } finally {
      this.saving.set(false);
    }
  }

  protected async removeKey(): Promise<void> {
    const ep = this.view()?.endpoint;
    if (!ep) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      this.view.set(await this.core.saveAiSettings({ endpoint: { baseUrl: ep.baseUrl, model: ep.model, clearApiKey: true } }));
      this.apiKey.set('');
      this.message.set(this.i18n.t('ai.key.removed'));
    } catch (e) {
      this.error.set(this.code(e));
    } finally {
      this.saving.set(false);
    }
  }

  protected async check(probe = false): Promise<void> {
    this.testing.set(true);
    this.error.set(null);
    try {
      await this.runCheck('', probe);
    } catch (e) {
      this.error.set(this.code(e));
    } finally {
      this.testing.set(false);
    }
  }

  private async runCheck(prefix = '', probe = false): Promise<void> {
    const saved = this.view()?.defaultProvider;
    if (!saved) {
      this.message.set(prefix + this.i18n.t('ai.needSave'));
      return;
    }
    const status = await this.core.providerStatus(saved, probe);
    if (status.session) {
      this.message.set(prefix + this.i18n.t('meter.' + status.session, { model: status.model ?? saved }));
      return;
    }
    const text = status.status === 'ready' && status.model ? this.i18n.t('ai.status.ready.model', { model: status.model }) : this.i18n.t('ai.status.' + status.status);
    this.message.set(prefix + text);
  }
}

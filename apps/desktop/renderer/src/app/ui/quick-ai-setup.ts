import { Component, computed, inject, input, output, signal } from '@angular/core';
import { BfFailure, CoreService, type AiSettingsView } from '../core/core.service';
import { Workbench, type ErrorKey } from '../core/workbench.service';
import { I18nService } from '../i18n.service';

export const OLLAMA_URL = 'http://localhost:11434/v1';
const AGENTS = [
  { id: 'codex', name: 'Codex', login: 'codex login' },
  { id: 'claude-code', name: 'Claude Code', login: 'claude auth login' },
] as const;

type AgentId = (typeof AGENTS)[number]['id'];
type ProviderId = AgentId | 'openai-compatible';

@Component({
  selector: 'bf-quick-ai-setup',
  templateUrl: './quick-ai-setup.html',
  styleUrl: './quick-ai-setup.css',
})
export class QuickAiSetup {
  readonly settings = input.required<AiSettingsView>();
  readonly projectId = input<string>();
  readonly disabled = input(false);
  readonly configured = output<void>();
  readonly applyingChange = output<boolean>();

  private readonly core = inject(CoreService);
  private readonly workbench = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  protected readonly agents = AGENTS;
  protected readonly detecting = signal(false);
  protected readonly applying = signal(false);
  protected readonly result = signal<{ models: string[] | null; available: AgentId[] } | null>(null);
  protected readonly error = signal<ErrorKey | null>(null);
  protected readonly applied = signal('');
  protected readonly usingOtherEndpoint = computed(() => {
    const endpoint = this.settings().endpoint;
    return !!endpoint && endpoint.baseUrl !== OLLAMA_URL;
  });

  protected async detect(): Promise<void> {
    if (this.disabled() || this.detecting() || this.applying()) return;
    this.detecting.set(true);
    this.error.set(null);
    this.applied.set('');
    try {
      const [models, ...agents] = await Promise.all([
        this.core.listModels(OLLAMA_URL).catch(() => null),
        ...AGENTS.map(async ({ id }) => {
          const status = await this.core.providerStatus(id).catch(() => null);
          return status?.status === 'ready' ? id : null;
        }),
      ]);
      this.result.set({ models, available: agents.filter((id): id is AgentId => id !== null) });
    } finally {
      this.detecting.set(false);
    }
  }

  protected async apply(provider: ProviderId, model?: string): Promise<void> {
    const result = this.result();
    if (!result || this.disabled() || this.applying() || this.detecting()) return;
    const local = provider === 'openai-compatible';
    if (local ? !model || !result.models?.includes(model) || this.usingOtherEndpoint() : !result.available.includes(provider)) return;

    const current = this.settings();
    const projectId = this.projectId();
    this.applying.set(true);
    this.applyingChange.emit(true);
    this.error.set(null);
    this.applied.set('');
    try {
      const endpoint = local && model ? { baseUrl: OLLAMA_URL, model } : undefined;
      if (endpoint || !projectId || !current.defaultProvider) {
        await this.core.saveAiSettings({
          ...(endpoint ? { endpoint } : {}),
          ...(!projectId || !current.defaultProvider ? { defaultProvider: provider } : {}),
        });
      }
      if (projectId) await this.workbench.saveSettings(projectId, { translator: provider });
      this.applied.set(local ? 'Ollama' : (AGENTS.find(({ id }) => id === provider)?.name ?? provider));
      this.configured.emit();
    } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'UNKNOWN');
    } finally {
      this.applying.set(false);
      this.applyingChange.emit(false);
    }
  }
}

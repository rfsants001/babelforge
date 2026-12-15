import { Component, DestroyRef, computed, inject, OnInit, signal } from '@angular/core';
import { LibraryTabs } from '../ui/library-tabs';
import type { BfError, IpcChannel, IpcRequest, IpcResponse, RetroProject, RetroProjectSummary } from '@babelforge/contracts';
import { BfApiService } from '../bf-api.service';
import { I18nService } from '../i18n.service';
import { RETRO_EN, RETRO_PT, PLATFORMS } from './retro-strings';

const SIZE = 20;

@Component({
  selector: 'bf-retro',
  imports: [LibraryTabs],
  templateUrl: './retro.html',
  styleUrl: './retro.css',
})
export class Retro implements OnInit {
  private readonly api = inject(BfApiService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly i18n = inject(I18nService);
  protected readonly names = PLATFORMS;
  protected readonly selection = signal<Extract<IpcResponse<'retro.pickImage'>, { ok: true }>['value']>(null);
  protected readonly projects = signal<RetroProjectSummary[]>([]);
  protected readonly project = signal<RetroProject | null>(null);
  protected readonly error = signal<BfError | null>(null);
  protected readonly status = signal('');
  protected readonly output = signal('');
  protected readonly busy = signal<string | null>(null);
  protected readonly stopping = signal(false);
  protected readonly target = signal('pt-BR');
  protected readonly provider = signal('codex');
  protected readonly page = signal(0);
  protected readonly pendingOnly = signal(false);
  protected readonly drafts = signal<Record<string, string>>({});
  protected readonly filtered = computed(() => (this.project()?.segments ?? [])
    .filter((segment) => !this.pendingOnly() || segment.target === null || segment.issue));
  protected readonly pageCount = computed(() => Math.max(1, Math.ceil(this.filtered().length / SIZE)));
  protected readonly rows = computed(() => this.filtered().slice(this.page() * SIZE, (this.page() + 1) * SIZE));

  ngOnInit(): void {
    void this.run('loading', async () => {
      this.projects.set(await this.call('retro.list', {}));
      try {
        const settings = await this.call('settings.ai.get', {});
        if (settings.defaultProvider && ['codex', 'claude-code', 'openai-compatible'].includes(settings.defaultProvider)) {
          this.provider.set(settings.defaultProvider);
        }
      } catch { /* A provider can still be chosen explicitly. */ }
    });
  }

  protected t(key: keyof typeof RETRO_EN): string {
    return (this.i18n.lang() === 'pt-BR' ? RETRO_PT : RETRO_EN)[key];
  }

  private async call<C extends IpcChannel>(channel: C, payload: IpcRequest<C>): Promise<Extract<IpcResponse<C>, { ok: true }>['value']> {
    const result = await this.api.invoke(channel, payload);
    if (!result.ok) throw result.error;
    return result.value as Extract<IpcResponse<C>, { ok: true }>['value'];
  }

  private async run(operation: string, task: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(operation);
    this.status.set('');
    this.error.set(null);
    try {
      await task();
    } catch (error) {
      this.error.set(error && typeof error === 'object' && 'code' in error
        ? error as BfError : { code: 'BUILD_FAILED', message: String(error) });
    } finally {
      this.busy.set(null);
    }
  }

  protected pick(kind: 'image' | 'ps3'): Promise<void> {
    return this.run('image', async () => {
      const item = await this.call(kind === 'image' ? 'retro.pickImage' : 'retro.pickPs3', {});
      if (item) {
        this.selection.set(item);
        this.output.set('');
      }
    });
  }

  protected template(): Promise<void> {
    return this.run('template', async () => {
      const item = this.selection();
      if (item) this.output.set((await this.call('retro.profileTemplate', { selection: item.selection })) ?? '');
    });
  }

  protected importProfile(): Promise<void> {
    return this.run('profile', async () => {
      const item = this.selection();
      if (!item) return;
      const project = await this.call('retro.importProfile', { selection: item.selection, targetLanguage: this.target() });
      if (!project) return;
      this.select(project);
      this.selection.set(null);
    });
  }

  protected open(id: string): Promise<void> {
    return this.run('loading', async () => this.select(await this.call('retro.get', { id })));
  }

  private select(project: RetroProject): void {
    this.page.set(0);
    this.pendingOnly.set(false);
    this.drafts.set({});
    this.update(project);
  }

  private update(project: RetroProject): void {
    this.project.set(project);
    this.projects.update((all) => {
      const { segments, ...summary } = project;
      void segments;
      return all.some((item) => item.id === project.id)
        ? all.map((item) => item.id === project.id ? summary : item) : [...all, summary];
    });
    if (this.page() >= this.pageCount()) this.page.set(this.pageCount() - 1);
  }

  protected changeDraft(id: string, value: string, original: string): void {
    if (value === original) return this.discard(id);
    this.drafts.update((drafts) => ({ ...drafts, [id]: value }));
  }

  protected discard(id: string): void {
    this.drafts.update((drafts) => {
      const remaining = { ...drafts };
      delete remaining[id];
      return remaining;
    });
  }

  protected save(segmentId: string): Promise<void> {
    return this.run('edit', async () => {
      const project = this.project();
      const target = this.drafts()[segmentId];
      if (!project || target === undefined) return;
      this.update(await this.call('retro.edit', { id: project.id, segmentId, target }));
      this.discard(segmentId);
      this.status.set(this.t('saved'));
    });
  }

  protected translate(): Promise<void> {
    return this.run('translate', async () => {
      const project = this.project();
      if (!project) return;
      this.stopping.set(false);
      let cursor: number | null = 0;
      while (cursor !== null && !this.stopping() && !this.destroyRef.destroyed) {
        const result: { project: RetroProject; next: number | null } = await this.call('retro.translateBatch', {
          id: project.id, providerId: this.provider(), cursor,
        });
        this.update(result.project);
        cursor = result.next;
      }
      if (this.destroyRef.destroyed) return;
      this.status.set(this.stopping() ? this.t('paused') : this.t('translated'));
    });
  }

  protected export(): Promise<void> {
    return this.run('export', async () => {
      const project = this.project();
      if (!project) return;
      const updated = await this.call('retro.export', { id: project.id });
      if (updated) this.update(updated);
    });
  }

  protected launch(): Promise<void> {
    return this.run('launch', async () => {
      const project = this.project();
      if (project && await this.call('retro.launch', { id: project.id })) this.status.set(this.t('launched'));
    });
  }
}

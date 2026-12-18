import { Component, computed, inject, linkedSignal, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BfFailure, CoreService } from '../core/core.service';
import { GlossaryStore } from '../core/glossary.service';
import { STATUSES, Workbench, type ErrorKey, type JobView } from '../core/workbench.service';
import { jobPercent } from '../ui/job-percent';
import { I18nService } from '../i18n.service';
import { QuickAiSetup } from '../ui/quick-ai-setup';
import { ProjectExchange } from './project-exchange';
import { TranslationPlanning } from './translation-planning';
import { ReviewSettings } from './review-settings';
import { QualityReport } from '../ui/quality-report';
import { ProjectUsagePanel } from '../ui/project-usage';
import { StateView } from '../ui/state-view';

@Component({
  selector: 'bf-project',
  imports: [StateView, QualityReport, ProjectUsagePanel, RouterLink, ReviewSettings, QuickAiSetup, TranslationPlanning, ProjectExchange],
  templateUrl: './project.html',
  styleUrl: './project.css',
})
export class Project {
  private readonly core = inject(CoreService);
  private readonly glossary = inject(GlossaryStore);
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  protected readonly providerId = computed(() => this.wb.project().data?.translation.providerChain[0]);
  protected readonly provider = resource({
    params: () => this.providerId(),
    loader: ({ params }) => this.core.providerStatus(params),
  });
  protected readonly readiness = computed(() => {
    if (this.provider.isLoading()) return 'checking';
    if (this.provider.error()) return 'error';
    return this.provider.hasValue() ? this.provider.value().status : 'unconfigured';
  });
  protected readonly ai = resource({ loader: () => this.core.aiSettings() });
  protected readonly tempPermission = computed(() => {
    const error = this.provider.error();
    return (error instanceof BfFailure && error.error.code === 'TEMP_WORKSPACE_UNAVAILABLE')
      || this.wb.job()?.error === 'TEMP_WORKSPACE_UNAVAILABLE';
  });
  /** `ollama` é apelido legado do endpoint OpenAI-compatível. */
  protected readonly currentId = computed(() => {
    const id = this.providerId();
    return id === 'ollama' ? 'openai-compatible' : id;
  });
  protected readonly chosen = linkedSignal(() => this.currentId() ?? '');
  protected readonly switchOptions = computed(() => {
    const ids = (this.ai.hasValue() ? this.ai.value().providers : []).filter((p) => p.configured).map((p) => p.id);
    const cur = this.currentId();
    return ids.length && cur && !ids.includes(cur) ? [cur, ...ids] : ids;
  });
  protected readonly switching = signal(false);
  protected readonly quickApplying = signal(false);
  protected readonly switched = signal(false);
  protected readonly switchError = signal<ErrorKey | null>(null);
  protected readonly providerName = computed(() => {
    const id = this.currentId();
    if (!id) return '';
    const base = this.nameOf(id);
    const m = this.ai.hasValue() ? this.ai.value().endpoint?.model : undefined;
    return id === 'openai-compatible' && m ? `${base} (${m})` : base;
  });
  protected readonly model = computed(() => this.provider.hasValue() ? this.provider.value().model : undefined);
  protected readonly cliUnchecked = computed(() => this.provider.hasValue() && this.provider.value().session === 'unverified');
  protected readonly providerHint = computed(() => {
    if (this.cliUnchecked()) return 'meter.unverified';
    const state = this.readiness();
    if (state === 'error' && this.tempPermission()) return 'error.TEMP_WORKSPACE_UNAVAILABLE';
    if (state === 'unconfigured' && this.switchOptions().some((id) => id !== this.currentId())) return 'provider.unconfigured.switch';
    if (state === 'unreachable' && (this.currentId() === 'claude-code' || this.currentId() === 'codex')) return 'provider.cli.unreachable';
    return state === 'model_missing' && !this.model() ? 'provider.model_missing.generic' : 'provider.' + state + '.hint';
  });
  protected nameOf(id: string): string {
    const key = id === 'openai-compatible' || id === 'ollama' ? 'endpoint' : id;
    const name = this.i18n.t('ai.project.name.' + key);
    return name.startsWith('ai.project.name.') ? id : name;
  }

  protected jobError(job: JobView): string {
    if (job.tempFolderBusy) return this.i18n.t('project.tempFolderBusy');
    if (job.error === 'PROVIDER_UNAVAILABLE' && (job.providerId === 'codex' || job.providerId === 'claude-code')) {
      return this.i18n.t('project.cliFailed', { provider: this.nameOf(job.providerId) });
    }
    return this.i18n.t('error.' + job.error);
  }

  protected reportedUsd(value: number): string {
    return value.toLocaleString(this.i18n.lang(), { style: 'currency', currency: 'USD', currencyDisplay: 'code', maximumFractionDigits: 4 });
  }

  protected selectAi(event: Event): void {
    this.chosen.set((event.target as HTMLSelectElement).value);
    this.switched.set(false);
    this.switchError.set(null);
  }

  protected async switchAi(): Promise<void> {
    const id = this.wb.project().data?.id;
    if (!id || this.active() || this.wb.jobAction() || this.switching() || this.quickApplying() || this.chosen() === this.currentId()) return;
    this.switching.set(true);
    this.switched.set(false);
    this.switchError.set(null);
    try {
      await this.wb.saveSettings(id, { translator: this.chosen() });
      this.switched.set(true);
    } catch (e) {
      this.switchError.set(e instanceof BfFailure ? e.error.code : 'UNKNOWN');
    } finally {
      this.switching.set(false);
    }
  }

  protected readonly glossaryBusy = computed(() => {
    const id = this.wb.project().data?.id;
    const pending = id ? this.glossary.session(id).pending() : null;
    return pending !== null && pending !== 'load';
  });
  protected readonly canTranslate = computed(() => this.readiness() === 'ready' && !this.switching() && !this.quickApplying() && !this.active() && !this.wb.jobAction() && !this.glossaryBusy());
  protected readonly statuses = STATUSES;
  protected readonly translatedCount = computed(() => this.wb.counts().translated + this.wb.counts().reviewed);
  protected readonly projectEstimate = computed(() => {
    const report = this.wb.report().data;
    const project = this.wb.project().data;
    return report && project?.gameId === report.gameId ? report.estimatedSegments : undefined;
  });
  protected readonly totalCount = computed(() => this.wb.totalSegments() - this.wb.counts().orphaned);
  protected readonly pct = computed(() => jobPercent(this.wb.job()));
  protected readonly active = computed(() => {
    const s = this.wb.job()?.state;
    return s === 'running' || s === 'paused';
  });
}

import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { Evidence } from '@babelforge/contracts';
import { TRANSLATION_TARGETS, type TranslationTarget, Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { GameRemoval } from '../ui/game-removal';
import { StateView } from '../ui/state-view';

@Component({
  selector: 'bf-compatibility',
  imports: [StateView, RouterLink, GameRemoval],
  templateUrl: './compatibility.html',
  styleUrl: './compatibility.css',
})
export class Compatibility {
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  private readonly router = inject(Router);

  protected readonly sourceLanguage = signal('en');
  protected readonly targetLanguages = TRANSLATION_TARGETS;
  protected readonly renpy = signal(false);
  protected readonly renpyTarget = signal<TranslationTarget>('pt-BR');

  protected chooseRenpyLanguage(value: string): void {
    const game = this.wb.selected();
    const target = this.targetLanguages.find((language) => language === value);
    if (!game || !target) return;
    this.renpy.set(true);
    this.renpyTarget.set(target);
    void this.wb.inspect(game, target);
  }

  protected readonly copied = signal(false);
  protected readonly diagnostic = computed(() => {
    const { phase, data, error } = this.wb.report();
    if (phase === 'error' && error) return JSON.stringify({ error }, null, 2);
    if (phase !== 'ready' || !data) return null;

    // Shared reports are an explicit allowlist. Evidence, titles and messages can contain local paths.
    return JSON.stringify({
      engine: data.engine.engine,
      confidence: Math.round(data.engine.confidence * 100) / 100,
      protection: data.protection.verdict,
      supportLevel: data.level,
      estimatedSegments: data.estimatedSegments,
      blockers: [...new Set(data.blockers.map(({ code }) => code))],
      formats: data.formatCoverage,
      coverage: data.textCoverage?.map(({ kind, status, segments }) => ({ kind, status, segments })),
    }, null, 2);
  });
  private readonly copyResult = signal<{ text: string; status: 'copied' | 'failed' } | null>(null);
  protected readonly diagnosticStatus = computed(() => {
    const result = this.copyResult();
    return result && result.text === this.diagnostic() ? result.status : null;
  });

  protected async copyDiagnostic(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.copyResult.set({ text, status: 'copied' });
    } catch {
      this.copyResult.set({ text, status: 'failed' });
    }
  }

  protected readonly unsupported = computed(() => {
    const code = this.wb.report().error ?? this.wb.report().data?.blockers[0]?.code;
    return code && (code === 'ENGINE_UNKNOWN' || code === 'ADAPTER_UNAVAILABLE' || code.startsWith('PROTECTED_')) ? code : null;
  });
  protected readonly transient = computed(() => ['PROVIDER_UNAVAILABLE', 'PROVIDER_RATE_LIMIT', 'SIDECAR_FAILED', 'UNKNOWN']
    .includes(this.wb.report().error ?? 'UNKNOWN'));

  protected async copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText('https://github.com/rfsants001/babelforge#readme');
      this.copied.set(true);
    } catch {
      this.copied.set(false);
    }
  }

  /** Motivo (traduzido) pelo qual "Criar projeto" está desabilitado; `null` se liberado. */
  protected readonly reason = computed<string | null>(() => {
    const b = this.wb.createBlocker();
    if (b === null) return null;
    if (b === 'NO_ADAPTER') return this.i18n.t('compat.noAdapterReason');
    return `${this.i18n.t('compat.blockedReason')} ${this.i18n.t('error.' + b)}`;
  });

  protected pct(v: number): number {
    return Math.round(v * 100);
  }

  protected number(value: number): string {
    return this.i18n.number(value);
  }

  protected protectionEvidence(p: { encrypted: Evidence[]; anticheat: Evidence[]; signed: Evidence[] }): Evidence[] {
    return [...p.encrypted, ...p.anticheat, ...p.signed];
  }

  protected retry(): void {
    const g = this.wb.selected();
    if (g) void this.wb.inspect(g);
  }

  protected async create(target?: string, sourceLang?: string): Promise<void> {
    if (await this.wb.createProject(target, sourceLang === 'ja' ? 'ja' : 'en')) await this.router.navigate(['/projects']);
  }
}

import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { Evidence } from '@babelforge/contracts';
import { TRANSLATION_TARGETS, Workbench } from '../core/workbench.service';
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

  protected readonly targetLanguages = TRANSLATION_TARGETS;
  protected readonly copied = signal(false);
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

  protected async create(target?: string): Promise<void> {
    if (await this.wb.createProject(target)) await this.router.navigate(['/projects']);
  }
}

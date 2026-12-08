import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { Evidence } from '@babelforge/contracts';
import { Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { GameRemoval } from '../ui/game-removal';
import { StateView } from '../ui/state-view';

@Component({
  selector: 'bf-compatibility',
  imports: [StateView, RouterLink, GameRemoval],
  template: `
    <header class="page-head">
      <div>
        <h1 tabindex="-1">{{ i18n.t('compat.title') }}</h1>
        @if (wb.selected(); as g) {
          <p class="sub">{{ g.title }}</p>
        }
      </div>
    </header>

    @if (!wb.selected()) {
      <bf-state kind="empty" title="compat.none" hint="compat.noneHint">
        <a class="btn" routerLink="/library">{{ i18n.t('nav.library') }}</a>
      </bf-state>
    } @else {
      @if (unsupported(); as code) {
        <section class="panel" aria-labelledby="compat-unsupported">
          <h2 id="compat-unsupported">{{ i18n.t('compat.unsupported') }}</h2>
          <p>{{ i18n.t('error.' + code) }}</p>
          @if (wb.report().data?.engine; as engine) {
            <p>{{ i18n.t('compat.engine') }}: {{ i18n.t('engine.' + engine.engine) }}</p>
          }
          <p>{{ i18n.t('compat.supportedToday') }}</p>
          <p class="mono">https://github.com/rfsants001/babelforge#readme</p>
          <button class="btn" type="button" (click)="copyLink()">{{ i18n.t('compat.copyLink') }}</button>
          <p role="status">{{ copied() ? i18n.t('compat.linkCopied') : '' }}</p>
          <div class="actions">
            <a class="btn" routerLink="/library">{{ i18n.t('compat.otherGame') }}</a>
            <bf-game-removal [gameId]="wb.selected()!.id" />
          </div>
        </section>
      }
      @switch (wb.report().phase) {
        @case ('loading') {
          <bf-state kind="loading" title="compat.loading" />
        }
        @case ('error') {
          @if (!unsupported()) {
          <bf-state kind="error" [code]="wb.report().error">
            @if (transient()) {
              <button type="button" class="btn" (click)="retry()">{{ i18n.t('common.retry') }}</button>
            }
          </bf-state>
          }
        }
        @case ('ready') {
          @if (wb.report().data; as r) {
            @if (reason() === null) {
              <section class="panel ok" aria-labelledby="compat-summary">
                <h2 id="compat-summary">{{ i18n.t('flow.compatReady') }}</h2>
                <p>{{ i18n.t('flow.compatNext') }}</p>
              </section>
            }
            <section class="panel" aria-labelledby="h-engine">
              <h2 id="h-engine">{{ i18n.t('compat.engine') }}</h2>
              <p class="big">
                {{ i18n.t('engine.' + r.engine.engine) }}
                <span class="dim">{{ pct(r.engine.confidence) }}% {{ i18n.t('library.confidence').toLowerCase() }}</span>
              </p>
              <h3>{{ i18n.t('compat.evidence') }}</h3>
              @if (r.engine.evidences.length === 0) {
                <p class="dim">{{ i18n.t('compat.noEvidence') }}</p>
              } @else {
                <table class="grid-table">
                  <thead>
                    <tr>
                      <th scope="col">{{ i18n.t('compat.kind') }}</th>
                      <th scope="col">{{ i18n.t('compat.path') }}</th>
                      <th scope="col">{{ i18n.t('compat.detail') }}</th>
                      <th scope="col">{{ i18n.t('compat.weight') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (e of r.engine.evidences; track e.path) {
                      <tr>
                        <td>{{ i18n.t('evidence.' + e.kind) }}</td>
                        <td class="mono">{{ e.path }}</td>
                        <td>{{ e.detail ?? '' }}</td>
                        <td>{{ pct(e.weight) }}%</td>
                      </tr>
                    }
                  </tbody>
                </table>
              }
            </section>

            <section class="panel" aria-labelledby="h-plan">
              <h2 id="h-plan">{{ i18n.t('compat.plan') }}</h2>
              <dl class="facts wide">
                <dt>{{ i18n.t('compat.adapter') }}</dt>
                <dd class="mono">{{ r.adapterId ?? i18n.t('compat.noAdapter') }}</dd>
                <dt>{{ i18n.t('library.support') }}</dt>
                <dd>{{ r.level ? r.level + ' - ' + i18n.t('level.' + r.level) : i18n.t('level.none') }}</dd>
                <dt>{{ i18n.t('compat.strategy') }}</dt>
                <dd>{{ r.strategy ? i18n.t('strategy.' + r.strategy) : '-' }}</dd>
                @if (r.estimatedSegments !== undefined) {
                  <dt>{{ i18n.t('compat.segments') }}</dt>
                  <dd>{{ r.estimatedSegments }}</dd>
                }
                <dt>{{ i18n.t('compat.protection') }}</dt>
                <dd>
                  <span class="tag" [class]="'verdict-' + r.protection.verdict">{{ i18n.t('verdict.' + r.protection.verdict) }}</span>
                  @for (ev of protectionEvidence(r.protection); track ev.path) {
                    <span class="mono dim"> {{ ev.path }}</span>
                  }
                </dd>
              </dl>
            </section>

            @if (r.blockers.length > 0) {
              <section class="panel danger" aria-labelledby="h-block">
                <h2 id="h-block">{{ i18n.t('compat.blockers') }}</h2>
                <ul class="plain">
                  @for (b of r.blockers; track b.code) {
                    <li><strong>{{ i18n.t('error.' + b.code) }}</strong> <span class="dim">{{ b.message }}</span></li>
                  }
                </ul>
              </section>
            }
            @if (r.warnings.length > 0) {
              <section class="panel warn" aria-labelledby="h-warn">
                <h2 id="h-warn">{{ i18n.t('compat.warnings') }}</h2>
                <ul class="plain">
                  @for (w of r.warnings; track w) {
                    <li>{{ w }}</li>
                  }
                </ul>
              </section>
            }

            <div class="cta-row">
              <button type="button" class="btn primary" [disabled]="reason() !== null || wb.project().phase === 'loading'" aria-describedby="why" (click)="create()">
                {{ i18n.t('compat.create') }}
              </button>
              @if (reason(); as why) {
                <p id="why" class="reason">{{ why }}</p>
              }
              @if (wb.project().phase === 'error') {
                <p class="reason" role="alert">{{ i18n.t('error.' + (wb.project().error ?? 'UNKNOWN')) }}</p>
              }
            </div>
          }
        }
      }
    }
  `,
})
export class Compatibility {
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  private readonly router = inject(Router);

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

  protected protectionEvidence(p: { encrypted: Evidence[]; anticheat: Evidence[]; signed: Evidence[] }): Evidence[] {
    return [...p.encrypted, ...p.anticheat, ...p.signed];
  }

  protected retry(): void {
    const g = this.wb.selected();
    if (g) void this.wb.inspect(g);
  }

  protected async create(): Promise<void> {
    if (await this.wb.createProject()) await this.router.navigate(['/projects']);
  }
}

import { Component, computed, inject, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CoreService } from '../core/core.service';
import { GlossaryStore } from '../core/glossary.service';
import { STATUSES, Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { ReviewSettings } from './review-settings';
import { StateView } from '../ui/state-view';

@Component({
  selector: 'bf-project',
  imports: [StateView, RouterLink, ReviewSettings],
  template: `
    <header class="page-head">
      <div>
        <h1 tabindex="-1">{{ i18n.t('project.title') }}</h1>
        @if (wb.project().data; as p) {
          <p class="sub">{{ p.name }}</p>
        }
      </div>
    </header>

    @if (wb.project().phase === 'loading') {
      <bf-state kind="loading" title="project.creating" />
    } @else if (wb.project().data; as p) {
      <section class="panel" aria-labelledby="h-setup">
        <h2 id="h-setup">{{ i18n.t('project.setup') }}</h2>
        <dl class="facts wide">
          <dt>{{ i18n.t('project.game') }}</dt>
          <dd>{{ p.gameTitle }}</dd>
          <dt>{{ i18n.t('project.languages') }}</dt>
          <dd class="mono">{{ p.languages.source }} <span aria-label="{{ i18n.t('project.to') }}">&rarr;</span> {{ p.languages.target }}</dd>
        </dl>
        <div class="cta-row">
          <a class="btn" routerLink="/glossary">{{ i18n.t('glossary.title') }}</a>
        </div>
        <p class="dim">{{ i18n.t('glossary.before') }}</p>
        <bf-review-settings [project]="p" [busy]="active() || wb.jobAction()" />
      </section>
      <section class="panel" aria-labelledby="h-ai">
        <h2 id="h-ai">{{ i18n.t('provider.heading') }}</h2>
        @if (providerId(); as id) {
          <p>{{ id === 'ollama' ? 'Ollama' : id }}</p>
        }
        <div role="status" id="provider-readiness">
          <p><strong>{{ i18n.t('provider.' + readiness() + '.title') }}</strong></p>
          <p>{{ i18n.t(providerHint(), { model: model() ?? '' }) }}</p>
          @if (readiness() === 'ready' && model(); as configuredModel) {
            <p>{{ i18n.t('provider.model', { model: configuredModel }) }}</p>
          }
        </div>
        @if (glossaryBusy()) {
          <p id="glossary-busy" role="status">{{ i18n.t('glossary.waitToTranslate') }}</p>
        }
        <div class="cta-row">
          <button type="button" class="btn primary" [attr.aria-describedby]="glossaryBusy() ? 'provider-readiness glossary-busy' : 'provider-readiness'"
                  [attr.aria-disabled]="!canTranslate() || null" (click)="canTranslate() && wb.translate()">{{ i18n.t('project.translate') }}</button>
          @if (providerId() && readiness() !== 'ready') {
            <button type="button" class="btn" [attr.aria-disabled]="provider.isLoading() || null"
                    (click)="!provider.isLoading() && provider.reload()">{{ i18n.t('provider.recheck') }}</button>
          }
        </div>
      </section>

      @if (wb.job(); as j) {
        <section class="panel" aria-labelledby="h-job">
          <h2 id="h-job">{{ i18n.t('project.progress') }}</h2>
          <div class="heat" role="progressbar" [attr.aria-valuenow]="pct()" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="i18n.t('project.progress')">
            <span class="heat-fill" [style.width.%]="pct()"></span>
          </div>
          @if (j.state === 'running' && j.stage === 'review') {
            <p role="status">{{ i18n.t('review.running') }}</p>
          }
          <p class="heat-meta">
            <strong>{{ pct() }}%</strong>
            <span role="status" class="state-pill" [class]="'job-' + j.state">{{ i18n.t('job.' + j.state) }}</span>
            <span class="dim">{{ i18n.t('project.batches') }}: {{ j.batches }}</span>
            <span class="dim">{{ i18n.t('project.tokens') }}: {{ j.tokensIn }} / {{ j.tokensOut }}</span>
          </p>
          @if (j.state === 'failed' && j.error) {
            <p class="reason" role="alert">{{ i18n.t('error.' + j.error) }}</p>
          }
          @if (wb.jobActionError(); as error) {
            <p class="reason" role="alert">{{ i18n.t('error.' + error) }}</p>
          }
          <div class="cta-row">
            @if (j.state === 'finished') {
              <a class="btn primary" routerLink="/editor">{{ i18n.t('flow.review') }}</a>
            }
            @if (j.state === 'paused') {
              <button type="button" class="btn" [disabled]="wb.jobAction()" (click)="wb.controlJob('resume')">{{ i18n.t('project.resume') }}</button>
            } @else {
              <button type="button" class="btn" [disabled]="j.state !== 'running' || wb.jobAction()" (click)="wb.controlJob('pause')">{{ i18n.t('project.pause') }}</button>
            }
            <button type="button" class="btn danger" [disabled]="!active() || wb.jobAction()" (click)="wb.controlJob('cancel')">{{ i18n.t('project.cancel') }}</button>
          </div>
        </section>
      }

      <section class="panel" aria-labelledby="h-counts">
        <h2 id="h-counts">{{ i18n.t('project.status') }}</h2>
        @if (wb.segmentsPhase().phase === 'loading') {
          <bf-state kind="loading" title="project.loadingSegments" />
        } @else if (wb.segmentsPhase().phase === 'error') {
          <bf-state kind="error" [code]="wb.segmentsPhase().error" />
        } @else {
          <ul class="counters">
            @for (s of statuses; track s) {
              <li>
                <span class="dot" [class]="'st-' + s" aria-hidden="true"></span>
                <span class="count">{{ wb.counts()[s] }}</span>
                <span class="dim">{{ i18n.t('status.' + s) }}</span>
              </li>
            }
          </ul>
        }
      </section>
    } @else if (wb.project().phase === 'error') {
      <bf-state kind="error" [code]="wb.project().error">
        <a class="btn" routerLink="/compatibility">{{ i18n.t('nav.compatibility') }}</a>
      </bf-state>
    } @else {
      <bf-state kind="empty" title="project.none" hint="project.noneHint">
        <a class="btn" routerLink="/library">{{ i18n.t('nav.library') }}</a>
      </bf-state>
    }
  `,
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
  protected readonly model = computed(() => this.provider.hasValue() ? this.provider.value().model : undefined);
  protected readonly providerHint = computed(() => {
    const state = this.readiness();
    return state === 'model_missing' && !this.model() ? 'provider.model_missing.generic' : 'provider.' + state + '.hint';
  });
  protected readonly glossaryBusy = computed(() => {
    const id = this.wb.project().data?.id;
    const pending = id ? this.glossary.session(id).pending() : null;
    return pending !== null && pending !== 'load';
  });
  protected readonly canTranslate = computed(() => this.readiness() === 'ready' && !this.active() && !this.wb.jobAction() && !this.glossaryBusy());
  protected readonly statuses = STATUSES;
  protected readonly pct = computed(() => Math.round((this.wb.job()?.progress ?? 0) * 100));
  protected readonly active = computed(() => {
    const s = this.wb.job()?.state;
    return s === 'running' || s === 'paused';
  });
}

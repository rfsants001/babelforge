import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { STATUSES, Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { StateView } from '../ui/state-view';

@Component({
  selector: 'bf-project',
  imports: [StateView, RouterLink],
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
          <dt>{{ i18n.t('project.provider') }}</dt>
          <dd class="mono">{{ p.translation.providerChain.join(' > ') }}</dd>

        </dl>
        <div class="cta-row">
          <button type="button" class="btn primary" [disabled]="active() || wb.jobAction()" (click)="wb.translate()">{{ i18n.t('project.translate') }}</button>
        </div>
      </section>

      @if (wb.job(); as j) {
        <section class="panel" aria-labelledby="h-job">
          <h2 id="h-job">{{ i18n.t('project.progress') }}</h2>
          <div class="heat" role="progressbar" [attr.aria-valuenow]="pct()" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="i18n.t('project.progress')">
            <span class="heat-fill" [style.width.%]="pct()"></span>
          </div>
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
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  protected readonly statuses = STATUSES;
  protected readonly pct = computed(() => Math.round((this.wb.job()?.progress ?? 0) * 100));
  protected readonly active = computed(() => {
    const s = this.wb.job()?.state;
    return s === 'running' || s === 'paused';
  });
}

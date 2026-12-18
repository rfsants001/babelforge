import { Component, inject, input, linkedSignal, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CoreService } from '../core/core.service';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-quality-report',
  imports: [RouterLink],
  styles: `:host{display:block;min-width:0} li{overflow-wrap:anywhere;margin-block:1rem} ul{padding-inline-start:1.25rem} a{display:inline-block;margin:4px 8px 4px 0}`,
  template: `
    <details class="panel panel-copy">
      <summary>{{ i18n.t('quality.title') }}</summary>
      <p>{{ i18n.t('quality.hint') }}</p>
      <button type="button" class="btn" (click)="run()" [disabled]="busy() || report.isLoading()">{{ i18n.t('quality.run') }}</button>
      @if (report.isLoading()) { <p role="status">{{ i18n.t('state.loading') }}</p> }
      @if (report.error()) { <p role="alert">{{ i18n.t('error.VALIDATION_FAILED') }}</p> }
      @if (report.hasValue()) {
        @if (report.value().coverage; as count) {
          <p role="status">{{ i18n.t('quality.ready', { ready: i18n.number(count.ready), total: i18n.number(count.total) }) }}</p>
        }
        <details>
          <summary>{{ i18n.t('quality.scope') }}</summary>
          @let inventory = report.value().inventory;
          @if (inventory?.estimatedSegments != null) {
            <p>{{ i18n.t('quality.extracted', { estimate: i18n.number(inventory!.estimatedSegments!), actual: i18n.number(report.value().coverage?.total ?? 0) }) }}</p>
          }
          @if (inventory?.textCoverage?.length || inventory?.formatCoverage?.length) {
            <ul>
              @for (item of inventory?.textCoverage; track $index) {
                <li>{{ i18n.t('coverage.' + item.kind) }} · {{ i18n.t('coverage.' + item.status) }}
                  @if (item.segments != null) { · {{ i18n.t('coverage.count', { n: i18n.number(item.segments) }) }} }
                </li>
              }
              @for (item of inventory?.formatCoverage; track $index) {
                <li>{{ i18n.t('format.' + item.format) }} · {{ item.status === 'unsupported' ? i18n.t('coverage.unsupported') : i18n.t('coverage.count', { n: i18n.number(item.segments) }) }}</li>
              }
            </ul>
          } @else {
            <p>{{ i18n.t('quality.unknown') }}</p>
          }
          <p>{{ i18n.t('quality.inGame') }}</p>
        </details>
        @if (report.value().groups; as groups) {
          <ul>
            @for (group of groups.slice(0, limit()); track $index) {
              <li>
                <strong>{{ group.file }} · {{ i18n.t('category.' + group.category) }}</strong>
                <p>{{ i18n.t('quality.counts', { count: group.total, reviewed: group.reviewed, kept: group.approvedCopies, errors: group.errors }) }}</p>
                @if (group.pending) {
                  <a routerLink="/editor" [queryParams]="{ file: group.file, category: group.category, pending: 1 }">{{ i18n.t('editor.pending') }} ({{ group.pending }})</a>
                }
                @if (group.possibleCopies) {
                  <a routerLink="/editor" [queryParams]="{ file: group.file, category: group.category, copies: 1 }">{{ i18n.t('editor.possibleCopy') }} ({{ group.possibleCopies }})</a>
                }
              </li>
            }
          </ul>
          @if (groups.length > limit()) {
            <button type="button" class="btn" (click)="limit.set(limit()+15)">{{ i18n.t('quality.more') }}</button>
          }
        }
      }
    </details>
  `,
})
export class QualityReport {
  private readonly core = inject(CoreService);
  protected readonly i18n = inject(I18nService);
  readonly projectId = input.required<string>();
  readonly busy = input.required<boolean>();
  private readonly requested = linkedSignal({ source: () => [this.projectId(), this.busy()], computation: () => false });
  protected readonly limit = signal(15);
  protected readonly report = resource({
    params: () => this.requested() && !this.busy() ? this.projectId() : undefined,
    loader: ({ params }) => this.core.preflight(params),
  });
  protected run() {
    this.limit.set(15);
    if (this.requested()) this.report.reload();
    else this.requested.set(true);
  }
}

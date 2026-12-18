import { Component, inject, input, resource, signal } from '@angular/core';
import { CoreService } from '../core/core.service';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-project-usage',
  styles: `:host { display:block; min-width:0 } .setting {display:flex; align-items:end; gap:12px; flex-wrap:wrap} .setting label{flex:1 1 12rem} .setting input{margin-top:6px;max-width:100%} p{overflow-wrap:anywhere}`,
  template: `
    <section class="panel panel-copy" aria-labelledby="usage-title">
      <h2 id="usage-title">{{ i18n.t('usage.heading') }}</h2>
      @if (meter.hasValue()) {
        @let m = meter.value();
        @if (m.calls) {
          <p>{{ i18n.t('usage.recorded', { input: i18n.number(m.inputTokens), output: i18n.number(m.outputTokens) }) }}</p>
          @if (m.cachedInputTokens != null) {
            <p>{{ i18n.t('usage.cache', { tokens: i18n.number(m.cachedInputTokens) }) }}</p>
          }
          @for (task of m.breakdown; track task.task) {
            <p class="dim">{{ i18n.t('usage.' + task.task) }} · {{ i18n.t('usage.detail', { calls: task.calls, input: i18n.number(task.inputTokens), output: i18n.number(task.outputTokens) }) }}</p>
          }
          @if (m.lastJob; as job) {
            <p class="dim">{{ i18n.t('usage.job', { input: i18n.number(job.inputTokens), output: i18n.number(job.outputTokens) }) }}</p>
          }
          @if (m.costUsd !== null) { <p>{{ i18n.t('project.reportedCost') }} · USD {{ m.costUsd.toFixed(4) }}</p> }
        } @else { <p class="dim">{{ i18n.t('project.usageUnavailable') }}</p> }
        @if (m.unmeasured) {
          <p>{{ i18n.t('usage.estimated', { calls: m.unmeasured, tokens: i18n.number(m.reserved) }) }}</p>
        }
        @if (m.uncertain && !busy()) {
          <p role="alert">{{ i18n.t('error.USAGE_UNCERTAIN') }}</p>
          @for (batch of m.unresolved; track batch.ref) {
            <p>#{{ batch.ref }} · {{ i18n.t('usage.' + batch.task) }} · {{ i18n.number(batch.estimate) }} tokens</p>
          }
          <button type="button" class="btn" [disabled]="saving()" (click)="change(undefined, true)">{{ i18n.t('usage.accept') }}</button>
        }
        @if (m.remaining !== null) {
          <p>{{ i18n.t('usage.remaining', { tokens: i18n.number(m.remaining), limit: i18n.number(m.limit ?? 0) }) }}</p>
        }
        <details>
          <summary>{{ i18n.t('usage.manage') }}</summary>
          <p class="dim">{{ i18n.t('usage.help') }}</p>
          <form class="setting" (submit)="$event.preventDefault(); change(limit.value ? limit.valueAsNumber : null)">
            <label>{{ i18n.t('usage.limit') }}
              <input #limit class="input" type="number" step="1" min="1" max="1000000000" [value]="m.limit ?? ''" [disabled]="busy() || saving()" />
            </label>
            <button class="btn" type="submit" [disabled]="busy() || saving()">{{ i18n.t('usage.save') }}</button>
          </form>
        </details>
      }
      @if (busy()) { <p class="dim">{{ i18n.t('usage.busy') }}</p> }
      @if (meter.error() || failed()) { <p role="alert">{{ i18n.t('usage.failed') }}</p> }
      @if (saved()) { <p role="status">{{ i18n.t('usage.saved') }}</p> }
    </section>
  `,
})
export class ProjectUsagePanel {
  readonly projectId = input.required<string>();
  readonly busy = input.required<boolean>();
  private readonly core = inject(CoreService);
  protected readonly i18n = inject(I18nService);
  protected readonly saving = signal(false);
  protected readonly failed = signal(false);
  protected readonly saved = signal(false);
  protected readonly meter = resource({
    params: () => ({ id: this.projectId(), busy: this.busy() }),
    loader: ({ params }) => this.core.projectUsage(params.id),
  });

  protected async change(limit?: number | null, acknowledge = false): Promise<void> {
    if (this.busy() || this.saving()) return;
    this.saving.set(true);
    this.saved.set(false);
    this.failed.set(false);
    try {
      const project = this.projectId();
      const result = await this.core.projectUsage(project, limit, acknowledge);
      if (this.projectId() === project) {
        this.meter.set(result);
        this.saved.set(true);
      }
    } catch { this.failed.set(true); }
    finally { this.saving.set(false); }
  }
}

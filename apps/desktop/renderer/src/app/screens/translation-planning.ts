import { Component, inject, input, linkedSignal, resource, signal } from '@angular/core';
import type { ProjectManifest, SegmentCategory, TranslationPlan, TranslationScope } from '@babelforge/contracts';
import { BfFailure, CoreService } from '../core/core.service';
import { Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-translation-planning',
  template: `
    <details class="panel panel-copy">
      <summary>{{ i18n.t("planning.title") }}</summary>
      @if (recent.hasValue() && recent.value(); as jobId) {
        <button class="btn" type="button" [disabled]="busy() || !canTranslate() || working()" (click)="recover(jobId)">
          {{ i18n.t("planning.recover") }}
        </button>
      }
      <form class="panel-copy" (submit)="$event.preventDefault(); preview()">
        <div class="field">
          <label for="plan-category">{{ i18n.t("planning.category") }}</label>
          <select class="input" id="plan-category" [value]="category()" (change)="choose($event)" [disabled]="working() || busy()">
            <option value="">{{ i18n.t("planning.all") }}</option>
            @for (item of available(); track item) {
              <option [value]="item">{{ i18n.t("category." + item) }}</option>
            }
          </select>
        </div>
        <div class="field">
          <label for="plan-sample">{{ i18n.t("planning.sample") }}</label>
          <input class="input" id="plan-sample" type="number" min="1" max="200" [disabled]="working() || busy()" [value]="sample() ?? ''" (input)="sample.set(value($event)); result.set(null)" />
        </div>
        <div class="field">
          @if (budget() || sample() || category()) { <p class="dim">{{ i18n.t('usage.skipReview') }}</p> }
          <label for="plan-budget">{{ i18n.t("planning.budget") }}</label>
          <input class="input" id="plan-budget" type="number" min="1" max="100000000" [disabled]="working() || busy()" [value]="budget() ?? ''" (input)="budget.set(value($event)); result.set(null)" />
        </div>
        <div class="actions">
          <button class="btn" type="submit" [disabled]="working() || busy()">{{ i18n.t("planning.preview") }}</button>
          @if (result(); as plan) {
            <button class="btn primary" type="button" [disabled]="!canTranslate() || working() || !plan.selected" (click)="run()">
              {{ i18n.t("planning.run") }}
            </button>
            <button class="btn" type="button" [disabled]="working() || busy()" (click)="preview(true)">{{ i18n.t("planning.refresh") }}</button>
          }
        </div>
        @if (working()) { <p role="status">{{ i18n.t("state.loading") }}</p> }
        @if (error(); as issue) { <p role="alert">{{ i18n.t("error." + issue) }}</p> }
        @if (result(); as plan) {
          <dl class="facts">
            <dt>{{ i18n.t("planning.reused") }}</dt><dd>{{ i18n.number(plan.reused) }}</dd>
            <dt>{{ i18n.t("planning.pending") }}</dt><dd>{{ i18n.number(plan.pending) }}</dd>
            <dt>{{ i18n.t("planning.selected") }}</dt><dd>{{ i18n.number(plan.selected) }}</dd>
            <dt>{{ i18n.t("planning.estimate") }}</dt><dd>{{ i18n.number(plan.estimatedInput) }} / {{ i18n.number(plan.estimatedOutput) }}</dd>
            <dt>{{ i18n.t("planning.changes") }}</dt><dd>+{{ plan.new }} / ~{{ plan.changed }} / −{{ plan.removed }}</dd>
          </dl>
          <p class="dim">{{ i18n.t("planning.hint") }}</p>
        }
      </form>
    </details>
  `,
})
export class TranslationPlanning {
  readonly project = input.required<ProjectManifest>();
  readonly busy = input.required<boolean>();
  readonly canTranslate = input.required<boolean>();
  private readonly core = inject(CoreService);
  private readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  protected readonly recent = resource({
    params: () => this.busy() ? undefined : this.project().id,
    loader: ({ params }) => this.core.recoverableJob(params),
  });
  protected readonly result = linkedSignal<TranslationPlan | null>(() => { this.project(); return null; });
  protected readonly category = signal<SegmentCategory | ''>('');
  protected readonly available = signal<SegmentCategory[]>(['menu', 'dialogue', 'description', 'other']);
  protected readonly sample = signal<number | null>(null);
  protected readonly budget = signal<number | null>(null);
  protected readonly working = signal(false);
  protected readonly error = signal<string | null>(null);

  protected value(event: Event): number | null {
    return (event.target as HTMLInputElement).valueAsNumber || null;
  }

  protected choose(event: Event): void {
    this.category.set((event.target as HTMLSelectElement).value as SegmentCategory | '');
    this.result.set(null);
  }

  private scope(): TranslationScope {
    const category = this.category(), sampleSize = this.sample(), tokenBudget = this.budget();
    return { ...(category ? { category } : {}), ...(sampleSize ? { sampleSize } : {}), ...(tokenBudget ? { tokenBudget } : {}) };
  }

  protected async preview(refresh = false): Promise<void> {
    const id = this.project().id;
    this.working.set(true);
    this.error.set(null);
    try {
      const plan = refresh ? await this.core.refreshProject(id) : await this.core.planProject(id, this.scope());
      if (this.project().id !== id) return;
      this.result.set(refresh ? { ...plan, selected: 0 } : plan);
      this.available.set(plan.categories);
      if (refresh) await this.wb.loadSegments(id);
    } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'UNKNOWN');
    } finally {
      this.working.set(false);
    }
  }

  protected async recover(id: string): Promise<void> {
    await this.wb.recoverJob(id);
    this.recent.reload();
  }

  protected async run(): Promise<void> {
    this.result.set(null);
    await this.wb.translate(this.scope());
  }
}

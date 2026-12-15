import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { BfFailure, CoreService } from '../core/core.service';
import { Workbench, type ErrorKey } from '../core/workbench.service';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-translation-report-import',
  styles: `
    details { padding: 4px 12px; border-radius: var(--bf-radius); border: 1px solid var(--bf-border); background: var(--bf-surface); }
    .field { margin-block: 8px 12px; }
  `,
  template: `
    <details>
      <summary>{{ i18n.t('report.open') }}</summary>
      <label class="field">{{ i18n.t('report.file') }}
        <input type="file" accept=".bfreport,application/json" [disabled]="busy()" (change)="read($event)" />
      </label>
      @if (busy()) { <p role="status">{{ i18n.t('state.loading') }}</p> }
      @if (error(); as code) {
        <p role="alert">{{ i18n.t(code === 'invalid' ? 'report.invalid' : code === 'WORKSPACE_MISSING' ? 'report.projectMissing' : 'error.' + code) }}</p>
      }
    </details>
  `,
})
export class TranslationReportImport {
  protected readonly i18n = inject(I18nService);
  private readonly core = inject(CoreService);
  private readonly wb = inject(Workbench);
  private readonly router = inject(Router);
  protected readonly busy = signal(false);
  protected readonly error = signal<ErrorKey | 'invalid' | null>(null);

  protected async read(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const { MAX_REPORT_FILE_BYTES, TranslationReportSchema } = await import('@babelforge/contracts');
      if (file.size > MAX_REPORT_FILE_BYTES) throw new Error();
      const report = TranslationReportSchema.parse(JSON.parse(await file.text()));
      const location = await this.core.locateReport(report);
      this.wb.openReportedProject(location, report);
      await this.router.navigate(['/editor'], { queryParams: { focus: location.segmentId, search: location.query } });
    } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'invalid');
    } finally {
      this.busy.set(false);
    }
  }
}

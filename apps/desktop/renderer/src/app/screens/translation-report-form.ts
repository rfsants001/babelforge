import { Component, inject, input, signal } from '@angular/core';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-translation-report-form',
  template: `
    <form class="panel-copy" (submit)="$event.preventDefault(); save($any($event.currentTarget))">
      <div class="field">
        <label>{{ i18n.t('report.kind') }}
          <select class="input" name="kind">
            @for (kind of kinds; track kind) { <option [value]="kind">{{ i18n.t('report.kind.' + kind) }}</option> }
          </select>
        </label>
      </div>
      @if (!segmentId()) {
        <label class="field">{{ i18n.t('report.query') }}
          <input class="input" name="query" maxlength="200" />
        </label>
      }
      <label class="field">{{ i18n.t('report.description') }}
        <textarea class="input" name="description" required maxlength="1000" rows="3"></textarea>
      </label>
      <label class="field">{{ i18n.t('report.image') }}
        <input type="file" name="image" accept="image/png,image/jpeg" />
      </label>
      <button type="submit" class="btn" [disabled]="busy()">{{ i18n.t('report.download') }}</button>
      @if (saved()) { <p role="status">{{ i18n.t('report.saved') }}</p> }
      @if (failed()) { <p role="alert">{{ i18n.t('report.invalid') }}</p> }
    </form>
  `,
  styles: [':host { display: block; margin-block-start: .75rem; } select, textarea { inline-size: 100%; } textarea { resize: vertical; } button { justify-self: start; }'],
})
export class TranslationReportForm {
  readonly patchId = input.required<string>();
  readonly patchVersion = input<string>();
  readonly patchRevision = input<string>();
  readonly segmentId = input<string>();
  readonly sourceHash = input<string>();
  protected readonly i18n = inject(I18nService);
  protected readonly kinds = ['untranslated', 'wording', 'clipping', 'other'] as const;
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly saved = signal(false);

  protected async save(form: HTMLFormElement): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    this.saved.set(false);
    try {
      const { MAX_REPORT_IMAGE_BYTES, TranslationReportSchema } = await import('@babelforge/contracts');
      const fields = new FormData(form);
      const chosen = fields.get('image');
      let image: { mime: string; base64: string } | undefined;
      if (chosen instanceof File && chosen.size > 0) {
        if (chosen.size > MAX_REPORT_IMAGE_BYTES || !['image/png', 'image/jpeg'].includes(chosen.type)) throw new Error();
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const url = typeof reader.result === 'string' ? reader.result : '';
            const data = url.split(',', 2)[1];
            if (data) resolve(data);
            else reject(new Error());
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(chosen);
        });
        image = { mime: chosen.type, base64 };
      }
      const query = String(fields.get('query') ?? '').trim();
      const report = TranslationReportSchema.parse({
        version: 1,
        patchId: this.patchId(),
        patchVersion: this.patchVersion(),
        patchRevision: this.patchRevision(),
        segmentId: this.segmentId(),
        sourceHash: this.sourceHash(),
        query: query || undefined,
        kind: fields.get('kind'),
        description: fields.get('description'),
        image,
      });
      const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' }));
      const link = document.createElement('a');
      link.download = 'babelforge-report.bfreport';
      link.href = url;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.saved.set(true);
    } catch {
      this.failed.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}

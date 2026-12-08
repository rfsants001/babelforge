import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import type { ProjectManifest } from '@babelforge/contracts';
import { BfFailure } from '../core/core.service';
import { Workbench, type ErrorKey } from '../core/workbench.service';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-review-settings',
  templateUrl: './review-settings.html',
  styles: `
    form { display: grid; gap: 12px; margin-block: 12px; max-width: 48rem; }
    textarea { resize: vertical; }
    details { margin-block-start: 14px; }
    p { margin: 0; }
    summary { min-height: 36px; padding-block: 7px; cursor: pointer; }
    .cta-row { margin: 0; }
  `,
})
export class ReviewSettings {
  readonly project = input.required<ProjectManifest>();
  readonly busy = input.required<boolean>();
  protected readonly i18n = inject(I18nService);
  private readonly wb = inject(Workbench);
  protected readonly reviewer = linkedSignal(() => this.project().translation.reviewer ?? '');
  protected readonly styleGuide = linkedSignal(() => this.project().translation.styleGuide ?? '');
  protected readonly translators = computed(() => this.project().translation.providerChain);
  protected readonly options = computed(() => {
    const saved = this.project().translation.reviewer;
    return [...new Set(saved ? [...this.translators(), saved] : this.translators())];
  });
  protected readonly saving = signal(false);
  protected readonly saved = signal(false);
  protected readonly error = signal<ErrorKey | null>(null);

  protected async save(): Promise<void> {
    if (this.busy() || this.saving()) return;
    this.saving.set(true);
    this.saved.set(false);
    this.error.set(null);
    try {
      await this.wb.saveSettings(this.project().id, { reviewer: this.reviewer() || null, styleGuide: this.styleGuide() });
      this.saved.set(true);
    } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'UNKNOWN');
    } finally {
      this.saving.set(false);
    }
  }
}

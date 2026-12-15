import { Component, ElementRef, afterNextRender, inject, input, linkedSignal, output, signal, viewChild } from '@angular/core';
import type { GlossaryEntry } from '../core/core.service';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-glossary-form',
  templateUrl: './glossary-form.html',
  styles: `
    form { display: grid; gap: 16px; margin: 16px 0; max-width: 48rem; padding-top: 16px; border-top: 1px solid var(--bf-border); }
    label.check { display: flex; align-items: center; gap: 8px; min-height: 36px; }
    input[type='checkbox'] { width: 24px; height: 24px; flex: none; }
    textarea { resize: vertical; }
  `,
})
export class GlossaryForm {
  readonly entry = input.required<GlossaryEntry>();
  readonly fixedTerm = input(false);
  readonly duplicate = input.required<boolean>();
  readonly busy = input.required<boolean>();
  readonly saveEntry = output<GlossaryEntry>();
  readonly dismiss = output<void>();
  protected readonly i18n = inject(I18nService);
  protected readonly draft = linkedSignal(() => this.entry());
  protected readonly keep = linkedSignal(() => !this.entry().translation && this.entry().term !== '');
  protected readonly kinds = ['name', 'place', 'item', 'ui', 'other'] as const;
  private readonly termField = viewChild<ElementRef<HTMLInputElement>>('termField');
  private readonly translationField = viewChild<ElementRef<HTMLInputElement>>('translationField');
  protected readonly termChanged = signal(false);

  constructor() {
    afterNextRender(() => (this.fixedTerm() ? this.translationField() ?? this.termField() : this.termField())?.nativeElement.focus());
  }

  protected patch(patch: Partial<GlossaryEntry>): void {
    this.draft.update((entry) => ({ ...entry, ...patch }));
  }

  protected submit(): void {
    const { term, translation, notes, kind, caseSensitive } = this.draft();
    const cleaned = translation?.trim();
    if (this.busy() || !term.trim() || (!this.keep() && !cleaned)) return;
    this.termChanged.set(false);
    this.saveEntry.emit({ term: term.trim(), kind, caseSensitive, ...(this.keep() || !cleaned ? {} : { translation: cleaned }),
      ...(notes?.trim() ? { notes: notes.trim() } : {}) });
  }
}

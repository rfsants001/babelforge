import { Component, computed, inject, input } from '@angular/core';
import { I18nService } from './i18n.service';

@Component({
  selector: 'bf-placeholder',
  template: `
    <section class="ph">
      <h1>{{ title() }}</h1>
      <p>{{ i18n.t('common.soon') }}</p>
    </section>
  `,
  styles: `
    .ph { padding: 32px; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    p { margin: 0; color: var(--bf-text-dim); }
  `,
})
export class Placeholder {
  protected readonly i18n = inject(I18nService);
  /** Preenchido pelo router a partir de `data.screen` (withComponentInputBinding não necessário: usa input via data). */
  readonly screen = input.required<string>();
  protected readonly title = computed(() => this.i18n.t(`nav.${this.screen()}`));
}

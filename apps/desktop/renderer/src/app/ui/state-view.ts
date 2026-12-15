import { Component, computed, inject, input } from '@angular/core';
import { I18nService } from '../i18n.service';
import type { ErrorKey } from '../core/workbench.service';

/** Estado vazio / carregando / erro, com ações projetadas (`<ng-content>`). */
@Component({
  selector: 'bf-state',
  styles: ':host { display: block; }',
  template: `
    <div class="state" [class]="kind()" [attr.role]="kind() === 'error' ? 'alert' : 'status'">
      @if (kind() === 'loading') {
        <span class="glyph" aria-hidden="true"></span>
      } @else {
        <svg class="pixel-icon" aria-hidden="true"><use [attr.href]="'brand/pixel-icons.svg#i-' + (kind() === 'error' ? 'alert' : 'folder')" /></svg>
      }
      <div>
        <p class="state-title">{{ heading() }}</p>
        @if (detail()) {
          <p class="state-hint">{{ detail() }}</p>
        }
        <div class="state-actions"><ng-content /></div>
      </div>
    </div>
  `,
})
export class StateView {
  private readonly i18n = inject(I18nService);
  readonly kind = input.required<'loading' | 'empty' | 'error'>();
  /** Chave i18n do título (vazio/carregando). */
  readonly title = input<string>('');
  readonly hint = input<string>('');
  /** Para `kind=error`: código do erro, traduzido via `error.<code>`. */
  readonly code = input<ErrorKey | undefined>(undefined);

  protected readonly heading = computed(() =>
    this.kind() === 'error' ? this.i18n.t('error.title') : this.i18n.t(this.title() || (this.kind() === 'loading' ? 'state.loading' : 'state.empty')),
  );
  protected readonly detail = computed(() => {
    if (this.kind() === 'error') return this.i18n.t(`error.${this.code() ?? 'UNKNOWN'}`);
    return this.hint() ? this.i18n.t(this.hint()) : '';
  });
}

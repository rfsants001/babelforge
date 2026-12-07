import { Component, computed, inject, signal } from '@angular/core';
import { LOG_LEVELS, Workbench, type LogLevel } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { StateView } from '../ui/state-view';

@Component({
  selector: 'bf-logs',
  imports: [StateView],
  template: `
    <header class="page-head">
      <div>
        <h1 tabindex="-1">{{ i18n.t('logs.title') }}</h1>
        <p class="sub">{{ i18n.t('logs.sub') }} ({{ lines().length }})</p>
      </div>
      <div class="actions">
        <label class="inline-label">
          <span>{{ i18n.t('logs.level') }}</span>
          <select class="input" [value]="level()" (change)="level.set($any($event.target).value)">
            @for (l of levels; track l) {
              <option [value]="l" [selected]="l === level()">{{ i18n.t('level.log.' + l) }}</option>
            }
          </select>
        </label>
        <button type="button" class="btn" (click)="wb.clearLogs()">{{ i18n.t('logs.clear') }}</button>
      </div>
    </header>

    @if (lines().length === 0) {
      <bf-state kind="empty" title="logs.empty" hint="logs.emptyHint" />
    } @else {
      <ol class="log" role="log" [attr.aria-label]="i18n.t('logs.title')">
        @for (l of lines(); track l.id) {
          <li [class]="'lg-' + l.level">
            <time class="mono dim">{{ l.at }}</time>
            <span class="lvl">{{ i18n.t('level.log.' + l.level) }}</span>
            <span>{{ i18n.t(l.key, l.params) }}</span>
          </li>
        }
      </ol>
    }
  `,
})
export class Logs {
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  protected readonly levels = LOG_LEVELS;
  protected readonly level = signal<LogLevel>('debug');
  /** Mais recentes primeiro; filtra por nível mínimo. */
  protected readonly lines = computed(() => {
    const min = LOG_LEVELS.indexOf(this.level());
    return this.wb
      .logs()
      .filter((l) => LOG_LEVELS.indexOf(l.level) >= min)
      .reverse();
  });
}

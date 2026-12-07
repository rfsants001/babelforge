import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { StateView } from '../ui/state-view';

export const LICENSES = ['CC-BY-4.0', 'CC-BY-SA-4.0', 'CC-BY-NC-4.0', 'CC0-1.0', 'All-Rights-Reserved'] as const;

@Component({
  selector: 'bf-export',
  imports: [StateView, RouterLink],
  template: `
    <header class="page-head">
      <div>
        <h1>{{ i18n.t('export.title') }}</h1>
        <p class="sub">{{ i18n.t('export.sub') }}</p>
      </div>
    </header>

    @if (!wb.project().data) {
      <bf-state kind="empty" title="export.none" hint="export.noneHint">
        <a class="btn" routerLink="/library">{{ i18n.t('nav.library') }}</a>
      </bf-state>
    } @else {
      <form class="panel form" (submit)="$event.preventDefault(); generate()">
        <div class="field">
          <label for="ex-title">{{ i18n.t('export.titleField') }}</label>
          <input id="ex-title" class="input" [value]="title()" (input)="title.set($any($event.target).value)" />
        </div>
        <div class="field">
          <label for="ex-authors">{{ i18n.t('export.authors') }}</label>
          <input id="ex-authors" class="input" [value]="authors()" (input)="authors.set($any($event.target).value)" aria-describedby="ex-authors-h" />
          <small id="ex-authors-h" class="dim">{{ i18n.t('export.authorsHint') }}</small>
        </div>
        <div class="field">
          <label for="ex-license">{{ i18n.t('export.license') }}</label>
          <select id="ex-license" class="input" [value]="license()" (change)="license.set($any($event.target).value)">
            @for (l of licenses; track l) {
              <option [value]="l" [selected]="l === license()">{{ l }}</option>
            }
          </select>
        </div>
        <div class="field">
          <label for="ex-out">{{ i18n.t('export.outputDir') }}</label>
          <input id="ex-out" class="input mono" [value]="outputDir()" (input)="outputDir.set($any($event.target).value)" />
        </div>
        <div class="cta-row">
          <button type="submit" class="btn primary" [disabled]="!valid() || wb.installer().phase === 'loading'">{{ i18n.t('export.generate') }}</button>
        </div>
      </form>

      @switch (wb.installer().phase) {
        @case ('loading') {
          <bf-state kind="loading" title="export.building" />
        }
        @case ('error') {
          <bf-state kind="error" [code]="wb.installer().error" />
        }
        @case ('ready') {
          <section class="panel ok" aria-labelledby="h-done">
            <h2 id="h-done">{{ i18n.t('export.done') }}</h2>
            <dl class="facts wide">
              <dt>{{ i18n.t('export.path') }}</dt>
              <dd class="mono" data-testid="installer-path">{{ wb.installer().path }}</dd>
              <dt>SHA-256</dt>
              <dd class="mono dim">{{ wb.installer().sha256 }}</dd>
            </dl>
          </section>
        }
      }
    }
  `,
})
export class Export {
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  protected readonly licenses = LICENSES;
  protected readonly title = signal(this.wb.project().data?.name ?? '');
  protected readonly authors = signal('');
  protected readonly license = signal<string>('CC-BY-4.0');
  protected readonly outputDir = signal('Babelforge/out');
  protected readonly valid = computed(() => this.title().trim() !== '' && this.outputDir().trim() !== '');

  protected async generate(): Promise<void> {
    if (!this.valid()) return;
    const chosen = await this.wb.buildInstaller(this.i18n.t('export.outputDir'));
    if (chosen !== null) this.outputDir.set(chosen);
  }
}

import { Component, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { GameInstall } from '@babelforge/contracts';
import { Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { StateView } from '../ui/state-view';

@Component({
  selector: 'bf-library',
  imports: [StateView],
  template: `
    <header class="page-head">
      <div>
        <h1>{{ i18n.t('library.title') }}</h1>
        <p class="sub">{{ i18n.t('library.sub') }}</p>
      </div>
      <div class="actions">
        <button type="button" class="btn" (click)="wb.loadLibrary()">{{ i18n.t('library.rescan') }}</button>
        <button type="button" class="btn primary" [attr.aria-expanded]="adding()" (click)="toggleAdd()">
          {{ i18n.t('library.addFolder') }}
        </button>
      </div>
    </header>

    @if (adding()) {
      <form class="inline-form" (submit)="$event.preventDefault(); add()">
        <label for="folder-path">{{ i18n.t('library.pathLabel') }}</label>
        <input id="folder-path" class="input mono" [value]="path()" (input)="path.set($any($event.target).value)" [placeholder]="i18n.t('library.pathPlaceholder')" />
        <button type="submit" class="btn primary" [disabled]="path().trim() === ''">{{ i18n.t('library.add') }}</button>
      </form>
    }

    @switch (wb.library().phase) {
      @case ('loading') {
        @if (wb.games().length === 0) {
          <bf-state kind="loading" title="library.loading" />
        }
      }
      @case ('error') {
        <bf-state kind="error" [code]="wb.library().error">
          <button type="button" class="btn" (click)="wb.loadLibrary()">{{ i18n.t('common.retry') }}</button>
        </bf-state>
      }
    }

    @if (wb.library().phase === 'ready' && wb.games().length === 0) {
      <bf-state kind="empty" title="library.empty" hint="library.emptyHint" />
    }

    <ul class="cards" aria-label="{{ i18n.t('library.title') }}">
      @for (g of wb.games(); track g.id) {
        <li class="card game">
          <div class="game-top">
            <h2>{{ g.title }}</h2>
            <span class="tag">{{ i18n.t('store.' + g.store) }}</span>
          </div>
          <p class="path mono" [title]="g.installDir">{{ g.installDir }}</p>
          @let sum = wb.summaries()[g.id];
          <dl class="facts">
            @if (sum === undefined) {
              <dt>{{ i18n.t('library.engine') }}</dt>
              <dd class="dim">{{ i18n.t('library.analyzing') }}</dd>
            } @else if (sum === null) {
              <dt>{{ i18n.t('library.engine') }}</dt>
              <dd class="dim">{{ i18n.t('library.unavailable') }}</dd>
            } @else {
              <dt>{{ i18n.t('library.engine') }}</dt>
              <dd>{{ i18n.t('engine.' + sum.engine.engine) }}</dd>
              <dt>{{ i18n.t('library.confidence') }}</dt>
              <dd>
                <span class="meter" role="img" [attr.aria-label]="pct(sum.engine.confidence) + '%'"
                  ><span [style.width.%]="pct(sum.engine.confidence)"></span></span
                >{{ pct(sum.engine.confidence) }}%
              </dd>
              <dt>{{ i18n.t('library.support') }}</dt>
              <dd>
                @if (sum.level) {
                  <span class="level" [class]="'lv-' + sum.level">{{ sum.level }}</span>
                  {{ i18n.t('level.' + sum.level) }}
                } @else {
                  <span class="level lv-none">-</span> {{ i18n.t('level.none') }}
                }
              </dd>
            }
          </dl>
          <button type="button" class="btn" (click)="open(g)">{{ i18n.t('library.openReport') }}</button>
        </li>
      }
    </ul>
  `,
})
export class Library implements OnInit {
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  private readonly router = inject(Router);
  protected readonly adding = signal(false);
  protected readonly path = signal('');

  ngOnInit(): void {
    if (this.wb.library().phase === 'idle') void this.wb.loadLibrary();
  }

  protected pct(v: number): number {
    return Math.round(v * 100);
  }

  protected async toggleAdd(): Promise<void> {
    if (this.adding()) {
      this.adding.set(false);
      return;
    }
    this.adding.set(true);
    const picked = await this.wb.pickFolder(this.i18n.t('library.pathLabel'));
    if (picked !== null) this.path.set(picked);
  }

  protected async add(): Promise<void> {
    const p = this.path().trim();
    if (!p) return;
    await this.wb.addFolder(p);
    if (this.wb.library().phase === 'ready') {
      this.path.set('');
      this.adding.set(false);
    }
  }

  protected async open(game: GameInstall): Promise<void> {
    void this.wb.inspect(game);
    await this.router.navigate(['/compatibility']);
  }
}

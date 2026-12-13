import { Component, ElementRef, OnInit, inject, input, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import type { GameInstall } from '@babelforge/contracts';
import { Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { GameRemoval } from '../ui/game-removal';
import { HomeIntro } from '../ui/home-intro';
import { InstalledTranslation } from './installed-translation';
import { TranslationReportImport } from './translation-report-import';
import { StateView } from '../ui/state-view';

@Component({
  selector: 'bf-library',
  imports: [HomeIntro, StateView, GameRemoval, InstalledTranslation, TranslationReportImport],
  styleUrl: './library.css',
  template: `
    @if (home()) {
      <bf-home-intro [adding]="adding()" [busy]="choosing() || wb.library().phase === 'loading'" (addFolder)="toggleAdd($event)" />
    } @else {
      <header class="page-head work-header">
        <div>
          <h1 tabindex="-1">{{ i18n.t('library.title') }}</h1>
          <p class="sub">{{ i18n.t('library.sub') }}</p>
        </div>
        <div class="actions">
          <button type="button" class="btn" (click)="wb.loadLibrary()">{{ i18n.t('library.rescan') }}</button>
          <button #addButton type="button" class="btn primary" [attr.aria-expanded]="adding()" (click)="toggleAdd(addButton)">
            {{ i18n.t('library.addFolder') }}
          </button>
        </div>
      </header>
    }

    <div class="work-area library-body">
      @if (!home()) { <bf-translation-report-import /> }
      @if (adding()) {
        <form id="folder-form" class="panel library-folder" (submit)="$event.preventDefault(); add()">
          <label for="folder-path">{{ i18n.t('library.pathLabel') }}</label>
          <input id="folder-path" class="input mono" [value]="path()" readonly [placeholder]="i18n.t('library.pathPlaceholder')" />
          <button #confirm type="submit" class="btn primary" [disabled]="path() === '' || wb.library().phase === 'loading'">{{ i18n.t('library.add') }}</button>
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

      @if (wb.removalNotice(); as notice) {
        <section class="panel library-notice panel-copy" (pointerenter)="wb.holdRemovalNotice('hover', true)" (pointerleave)="wb.holdRemovalNotice('hover', false)"
                 (focusin)="wb.holdRemovalNotice('focus', true)" (focusout)="wb.holdRemovalNotice('focus', false)">
          <p role="status">{{ i18n.t(notice.restored ? 'remove.restored' : 'remove.removed', { title: notice.title }) }}</p>
          @if (notice.canRestore) {
            <button class="btn" type="button" [attr.aria-disabled]="wb.restoringGame() || null" (click)="wb.restoreRemovedGame()">{{ i18n.t('remove.undo') }}</button>
          }
          @if (notice.error; as code) { <p class="reason" role="alert">{{ i18n.t('error.' + code) }}</p> }
        </section>
      }

      <p class="library-status" role="status">{{ added() ? i18n.t('home.added') : '' }}</p>

      @if (home()) {
        <h2 class="library-heading" id="library-games">{{ i18n.t('home.yourGames') }}</h2>
      }
      @if (wb.library().phase === 'ready' && wb.games().length === 0) {
        <bf-state kind="empty" title="library.empty" hint="library.emptyHint" />
      }

      <ul id="game-cards" class="cards" aria-label="{{ i18n.t('library.title') }}">
        @for (g of wb.games(); track g.id) {
          <li class="card game">
            <div class="game-art" aria-hidden="true"><span>{{ initials(g.title) }}</span></div>
            <bf-game-removal class="game-close" [gameId]="g.id" [title]="g.title" [iconOnly]="true" />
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
                <dt>{{ i18n.t('compat.detectionConfidence') }}</dt>
                <dd>{{ pct(sum.engine.confidence) }}%</dd>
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
            <div class="game-actions">
              <button type="button" class="btn" (click)="open(g)">{{ i18n.t('library.openReport') }}</button>
            </div>
            @if (!home()) { <bf-installed-translation [game]="g" /> }
          </li>
        }
      </ul>
    </div>
  `,
})
export class Library implements OnInit {
  readonly home = input(false);
  private readonly confirm = viewChild<ElementRef<HTMLButtonElement>>('confirm');
  protected readonly choosing = signal(false);
  protected readonly added = signal(false);
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  private readonly router = inject(Router);
  protected readonly adding = signal(false);
  protected readonly path = signal('');

  ngOnInit(): void {
    if (this.wb.library().phase === 'idle') void this.wb.loadLibrary();
  }

  protected initials(title: string): string {
    return title.trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase();
  }

  protected pct(v: number): number {
    return Math.round(v * 100);
  }

  private addTrigger: HTMLButtonElement | undefined;

  protected async toggleAdd(trigger: HTMLButtonElement): Promise<void> {
    if (this.adding()) {
      this.adding.set(false);
      this.path.set('');
      return;
    }
    if (this.choosing()) return;
    this.addTrigger = trigger;
    this.choosing.set(true);
    try {
      const picked = await this.wb.pickFolder(this.i18n.t('library.pathLabel'));
      if (picked !== null) {
        this.path.set(picked);
        this.adding.set(true);
        requestAnimationFrame(() => this.confirm()?.nativeElement.focus());
      } else {
        trigger.focus();
      }
    } finally {
      this.choosing.set(false);
    }
  }

  protected async add(): Promise<void> {
    const p = this.path();
    if (!p) return;
    this.added.set(false);
    await this.wb.addFolder(p);
    if (this.wb.library().phase === 'ready') {
      this.added.set(true);
      this.path.set('');
      this.adding.set(false);
      this.addTrigger?.focus();
    }
  }

  protected async open(game: GameInstall): Promise<void> {
    void this.wb.inspect(game);
    await this.router.navigate(['/compatibility']);
  }
}

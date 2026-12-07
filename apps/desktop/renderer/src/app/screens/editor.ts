import { CdkFixedSizeVirtualScroll, CdkVirtualForOf, CdkVirtualScrollViewport } from '@angular/cdk/scrolling';
import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SegmentStatus } from '@babelforge/contracts';
import type { EditorSegment } from '../core/core.service';
import { checkTarget, splitTokens } from '../core/segments';
import { STATUSES, Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { StateView } from '../ui/state-view';

export const ROW_HEIGHT = 56;

@Component({
  selector: 'bf-editor',
  imports: [CdkVirtualScrollViewport, CdkFixedSizeVirtualScroll, CdkVirtualForOf, StateView, RouterLink],
  host: { class: 'editor-host' },
  template: `
    <header class="page-head">
      <div>
        <h1 tabindex="-1">{{ i18n.t('editor.title') }}</h1>
        <p class="sub">{{ i18n.t('editor.count') }}: {{ rows().length }} / {{ wb.segments().length }}</p>
      </div>
      <div class="actions filters">
        <label>
          <span class="sr-only">{{ i18n.t('editor.filterStatus') }}</span>
          <select class="input" [value]="status()" (change)="status.set($any($event.target).value)" [attr.aria-label]="i18n.t('editor.filterStatus')">
            <option value="all">{{ i18n.t('editor.allStatuses') }}</option>
            @for (s of statuses; track s) {
              <option [value]="s">{{ i18n.t('status.' + s) }}</option>
            }
          </select>
        </label>
        <label>
          <span class="sr-only">{{ i18n.t('editor.search') }}</span>
          <input type="search" class="input" [value]="query()" (input)="query.set($any($event.target).value)" [placeholder]="i18n.t('editor.search')" [attr.aria-label]="i18n.t('editor.search')" />
        </label>
      </div>
    </header>

    @if (wb.segmentError(); as error) {
      <bf-state kind="error" [code]="error" />
    }
    @if (!wb.project().data) {
      <bf-state kind="empty" title="editor.none" hint="editor.noneHint">
        <a class="btn" routerLink="/library">{{ i18n.t('nav.library') }}</a>
      </bf-state>
    } @else if (wb.segmentsPhase().phase === 'loading') {
      <bf-state kind="loading" title="editor.loading" />
    } @else if (wb.segmentsPhase().phase === 'error') {
      <bf-state kind="error" [code]="wb.segmentsPhase().error" />
    } @else if (wb.segments().length === 0) {
      <bf-state kind="empty" title="editor.noSegments" />
    } @else {
      <div class="seg-grid" role="table" [attr.aria-rowcount]="rows().length + 1" [attr.aria-label]="i18n.t('editor.title')">
        <div class="seg-row seg-head" role="row">
          <span role="columnheader">{{ i18n.t('editor.source') }}</span>
          <span role="columnheader">{{ i18n.t('editor.target') }}</span>
          <span role="columnheader">{{ i18n.t('editor.status') }}</span>
          <span role="columnheader">{{ i18n.t('editor.speaker') }}</span>
        </div>
        @if (rows().length === 0) {
          <bf-state kind="empty" title="editor.noMatch" hint="editor.noMatchHint" />
        } @else {
          <cdk-virtual-scroll-viewport [itemSize]="rowHeight" class="seg-viewport">
            <div *cdkVirtualFor="let s of rows(); let index = index; trackBy: trackId" class="seg-row" role="row" [attr.aria-rowindex]="index + 2" [style.height.px]="rowHeight">
              <span class="cell-src" role="cell" [title]="s.source">
                @for (p of tokens(s.source); track $index) {
                  <span [class.tok]="p.token">{{ p.text }}</span>
                }
              </span>
              <span class="cell-dst" role="cell">
                @if (editing() === s.id) {
                  <input #editInput class="input edit" [value]="s.target" [attr.aria-label]="i18n.t('editor.editTarget')" (keydown.enter)="commit(s, $any($event.target).value)" (keydown.escape)="endEdit()" (blur)="commit(s, $any($event.target).value, false)" [readOnly]="wb.savingSegment()" />
                } @else {
                  <button type="button" class="cell-btn" [attr.aria-label]="i18n.t('editor.editTarget') + ': ' + s.id" (click)="startEdit(s.id, $any($event.currentTarget))" [disabled]="wb.savingSegment()">
                    @if (s.target === '') {
                      <span class="dim">{{ i18n.t('editor.emptyTarget') }}</span>
                    } @else {
                      @for (p of tokens(s.target); track $index) {
                        <span [class.tok]="p.token">{{ p.text }}</span>
                      }
                    }
                  </button>
                }
                @for (i of issues(s); track $index) {
                  <span class="issue" tabindex="0" [class]="'sev-' + i.severity" [title]="i18n.t('issue.' + i.rule)">{{ i18n.t('issue.' + i.rule) }}</span>
                }
              </span>
              <span class="cell-st" role="cell"><span class="dot" [class]="'st-' + s.status" aria-hidden="true"></span>{{ i18n.t('status.' + s.status) }}</span>
              <span class="cell-sp dim" role="cell">{{ s.speaker ?? '' }}</span>
            </div>
          </cdk-virtual-scroll-viewport>
        }
      </div>
    }
  `,
})
export class Editor {
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  protected readonly statuses = STATUSES;
  protected readonly rowHeight = ROW_HEIGHT;
  protected readonly status = signal<SegmentStatus | 'all'>('all');
  protected readonly query = signal('');
  protected readonly editing = signal<string | null>(null);
  private readonly input = viewChild<ElementRef<HTMLInputElement>>('editInput');

  protected readonly rows = computed(() => {
    const st = this.status();
    const q = this.query().trim().toLowerCase();
    return this.wb.segments().filter(
      (s) => (st === 'all' || s.status === st) && (q === '' || s.id.includes(q) || s.source.toLowerCase().includes(q) || s.target.toLowerCase().includes(q)),
    );
  });

  protected trackId = (_: number, s: EditorSegment): string => s.id;
  protected tokens = splitTokens;
  protected issues(s: EditorSegment) {
    return s.issues ?? checkTarget(s.source, s.target);
  }

  private previousButton: HTMLButtonElement | null = null;

  protected startEdit(id: string, button: HTMLButtonElement): void {
    this.previousButton = button;
    this.editing.set(id);
    requestAnimationFrame(() => this.input()?.nativeElement.focus());
  }

  protected endEdit(restoreFocus = true): void {
    const row = this.input()?.nativeElement.closest('.seg-row') ?? this.previousButton?.closest('.seg-row');
    this.editing.set(null);
    if (restoreFocus) requestAnimationFrame(() => row?.querySelector<HTMLElement>('.cell-btn')?.focus());
  }

  protected async commit(s: EditorSegment, value: string, restoreFocus = true): Promise<void> {
    if (this.editing() !== s.id || this.wb.savingSegment()) return;
    if (value === s.target || await this.wb.editTarget(s.id, value)) {
      this.endEdit(restoreFocus);
    }
  }
}

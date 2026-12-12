import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type { SegmentCategory, SegmentStatus } from '@babelforge/contracts';
import { CoreService, type EditorSegment } from '../core/core.service';
import { checkTarget, splitTokens } from '../core/segments';
import { STATUSES, Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { SegmentContextImage } from './segment-context-image';
import { StateView } from '../ui/state-view';

const PAGE_SIZE = 20;

@Component({
  selector: 'bf-editor',
  imports: [StateView, RouterLink, SegmentContextImage],
  template: `
    <header class="page-head">
      <div>
        <h1 tabindex="-1">{{ i18n.t('editor.title') }}</h1>
        <p class="sub">{{ i18n.t('editor.count') }}: {{ rows().length }} / {{ wb.segments().length }}</p>
      </div>
      <div class="actions filters">
        <label>
          <span class="sr-only">{{ i18n.t('editor.filterStatus') }}</span>
          <select class="input" [value]="status()" (change)="filterStatus($any($event.target).value)" [attr.aria-label]="i18n.t('editor.filterStatus')">
            <option value="all">{{ i18n.t('editor.allStatuses') }}</option>
            <option value="ai-review">{{ i18n.t('review.flagged') }}</option>
            @for (s of statuses; track s) {
              <option [value]="s">{{ i18n.t('status.' + s) }}</option>
            }
          </select>
        </label>
        <select class="input" [value]="category()" (change)="filterCategory($any($event.target).value)" [attr.aria-label]="i18n.t('planning.category')">
          <option value="">{{ i18n.t('planning.all') }}</option>
          @for (kind of categories; track kind) { <option [value]="kind">{{ i18n.t('category.' + kind) }}</option> }
        </select>
        <label><input type="checkbox" [checked]="blocking()" (change)="filterBlocking($any($event.target).checked)" /> {{ i18n.t('editor.blockingOnly') }}</label>
        <button type="button" class="btn" (click)="nextBlocker()" [disabled]="!blockers().length">{{ i18n.t('editor.nextBlocker') }}</button>
        <label>
          <span class="sr-only">{{ i18n.t('editor.search') }}</span>
          <input #searchInput type="search" class="input" [value]="query()" (input)="filterQuery($any($event.target).value)" [placeholder]="i18n.t('editor.search')" [attr.aria-label]="i18n.t('editor.search')" />
        </label>
      </div>
    </header>

    @if (wb.projectIgnoredReviews().size) {
      <div class="cta-row">
        <button type="button" class="btn" (click)="restoreReviews()">{{ i18n.t('review.restore') }}</button>
      </div>
    }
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
      @if (rows().length === 0) {
        <bf-state kind="empty" title="editor.noMatch" hint="editor.noMatchHint" />
      } @else {
        <p class="editor-note" id="editor-keys">{{ i18n.t('editor.keyboard') }}</p>
        <p class="editor-note">{{ i18n.t('review.exportHint') }}</p>
        @if (pageCount() > 1) {
          <nav class="cta-row editor-pages" [attr.aria-label]="i18n.t('editor.pages')">
            <button type="button" class="btn" [attr.aria-disabled]="page() === 0 || null" (click)="changePage(-1)">
              {{ i18n.t('editor.previous') }}
            </button>
            <span role="status">{{ i18n.t('editor.page', { current: page() + 1, total: pageCount() }) }}</span>
            <button type="button" class="btn" [attr.aria-disabled]="page() === pageCount() - 1 || null" (click)="changePage(1)">
              {{ i18n.t('editor.next') }}
            </button>
          </nav>
        }
        <div class="seg-grid" role="table" [attr.aria-rowcount]="rows().length + 1" [attr.aria-label]="i18n.t('editor.title')">
          <div class="seg-row seg-head" role="row" aria-rowindex="1">
            <span role="columnheader">{{ i18n.t('editor.source') }}</span>
            <span role="columnheader">{{ i18n.t('editor.target') }}</span>
            <span role="columnheader">{{ i18n.t('editor.status') }}</span>
            <span role="columnheader">{{ i18n.t('editor.speaker') }}</span>
          </div>
          @for (s of visibleRows(); track s.id; let index = $index) {
            <div class="seg-row" role="row" [attr.data-segment]="s.id" [attr.aria-rowindex]="page() * pageSize + index + 2">
              <div class="cell-src" role="cell">
                <span class="cell-label" aria-hidden="true">{{ i18n.t('editor.source') }}</span>
                <span class="segment-text">@for (p of tokens(s.source); track $index) {<span [class.tok]="p.token">{{ p.text }}</span>}</span>
              </div>
              <div class="cell-dst" role="cell">
                <span class="cell-label" aria-hidden="true">{{ i18n.t('editor.target') }}</span>
                @if (editing() === s.id) {
                  <textarea #editInput class="input edit" [value]="s.target" [attr.aria-label]="i18n.t('editor.editTarget')"
                            aria-describedby="editor-keys" (keydown.enter)="onEnter(s, $event)" (keydown.escape)="endEdit()"
                            (blur)="commit(s, $any($event.target).value, false)" [readOnly]="wb.savingSegment()"></textarea>
                } @else {
                  <button type="button" class="cell-btn" [attr.aria-label]="(s.target || i18n.t('editor.emptyTarget')) + ' — ' + i18n.t('editor.editTarget') + ' (' + s.id + ')'"
                          (click)="startEdit(s.id, $any($event.currentTarget))" [disabled]="wb.savingSegment()">
                    @if (s.target === '') {
                      <span class="dim">{{ i18n.t('editor.emptyTarget') }}</span>
                    } @else {
                      @for (p of tokens(s.target); track $index) {<span [class.tok]="p.token">{{ p.text }}</span>}
                    }
                  </button>
                }
                @if (s.previousSource; as previous) {
                  <details><summary>{{ i18n.t('editor.previousSource') }}</summary><p class="segment-text">{{ previous }}</p></details>
                }
                @if (s.history?.length) {
                  <details><summary>{{ i18n.t('editor.history') }}</summary>
                    @for (item of s.history; track $index) { <p class="segment-text">{{ item.target }}</p> }
                  </details>
                }
                @if (s.status !== 'reviewed') {
                  <button type="button" class="btn" (click)="findSuggestion(s.id)" [disabled]="wb.savingSegment()">{{ i18n.t('editor.memory') }}</button>
                  @if (memory()?.id === s.id) {
                    @if (memory()?.target; as suggestion) {
                      <p class="segment-text">{{ suggestion }}</p>
                      <button #applyMemory type="button" class="btn" (click)="applyReview(s.id, suggestion, applyMemory)">{{ i18n.t('review.apply') }}</button>
                    } @else { <p role="status">{{ i18n.t('editor.memoryEmpty') }}</p> }
                  }
                }
                @for (i of issues(s); track $index) {
                  <span class="issue" [class]="'sev-' + i.severity">{{ i18n.t('issue.' + i.rule) }}</span>
                }
                @for (warning of glossaryWarnings(s); track $index) {
                  <p class="review-message">{{ warning.message }}</p>
                }
                @if (visibleReview(s); as review) {
                  <section class="review-note" [attr.aria-label]="i18n.t('issue.ai-review')">
                    <strong>{{ i18n.t('issue.ai-review') }}</strong>
                    <p class="review-message">{{ review.message }}</p>
                    @if (review.suggestion !== undefined) {
                      <p class="segment-text">{{ review.suggestion }}</p>
                    }
                    <div class="actions">
                      @if (review.suggestion !== undefined) {
                        <button #apply type="button" class="btn" [disabled]="wb.savingSegment() || editing() === s.id"
                                (click)="applyReview(s.id, review.suggestion, apply)">{{ i18n.t('review.apply') }}</button>
                      }
                      <button #ignore type="button" class="btn" (click)="ignoreReview(s.id, ignore)">{{ i18n.t('review.ignore') }}</button>
                    </div>
                  </section>
                }
              </div>
              <div class="cell-st" role="cell">
                <span class="cell-label" aria-hidden="true">{{ i18n.t('editor.status') }}</span>
                <span class="dot" [class]="'st-' + s.status" aria-hidden="true"></span>{{ i18n.t('status.' + s.status) }}
              </div>
              <div class="cell-sp dim" role="cell">
                @if (wb.project().data; as project) {
                  <bf-segment-context-image [segmentKey]="project.id + ':' + s.id" />
                }
                @if (s.scene; as scene) { <p>{{ scene }}</p> }
                @if (s.speaker) {
                  <span class="cell-label" aria-hidden="true">{{ i18n.t('editor.speaker') }}</span>{{ s.speaker }}
                }
              </div>
            </div>
          }
        </div>
      }
    }
  `,
})
export class Editor {
  private readonly core = inject(CoreService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly categories = ['menu', 'dialogue', 'description', 'other'] as const;
  protected readonly category = signal<SegmentCategory | ''>('');
  protected readonly blocking = signal(false);
  protected readonly memory = signal<{ id: string; target?: string | undefined } | null>(null);
  private activeBlocker = '';
  protected readonly blockers = computed(() => this.wb.segments().filter((segment) => this.isBlocking(segment)));
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  protected readonly statuses = STATUSES;
  protected readonly pageSize = PAGE_SIZE;
  private readonly pageIndex = signal(0);
  protected readonly status = signal<SegmentStatus | 'all' | 'ai-review'>('all');
  protected readonly query = signal(inject(ActivatedRoute).snapshot.queryParamMap.get('segment') ?? '');
  protected readonly editing = signal<string | null>(null);
  private readonly input = viewChild<ElementRef<HTMLTextAreaElement>>('editInput');

  protected readonly rows = computed(() => {
    const st = this.status();
    const q = this.query().trim().toLowerCase();
    return this.wb.segments().filter(
      (s) => (!this.category() || (s.category ?? 'other') === this.category())
        && (!this.blocking() || this.isBlocking(s)) && (st === 'all' || (st === 'ai-review' ? Boolean(this.visibleReview(s)) : s.status === st)) && (q === '' || s.id.toLowerCase().includes(q) || s.source.toLowerCase().includes(q) || s.target.toLowerCase().includes(q)),
    );
  });

  protected readonly pageCount = computed(() => Math.ceil(this.rows().length / PAGE_SIZE));
  protected readonly page = computed(() => Math.min(this.pageIndex(), Math.max(0, this.pageCount() - 1)));
  protected readonly visibleRows = computed(() => this.rows().slice(this.page() * PAGE_SIZE, (this.page() + 1) * PAGE_SIZE));

  private isBlocking(s: EditorSegment): boolean {
    return s.status === 'blocked' || s.issues?.some((issue) => issue.severity === 'error') === true;
  }

  protected filterCategory(category: SegmentCategory | ''): void {
    this.category.set(category);
    this.pageIndex.set(0);
  }

  protected filterBlocking(value: boolean): void {
    this.blocking.set(value);
    this.pageIndex.set(0);
  }

  protected nextBlocker(): void {
    const blockers = this.blockers();
    if (!blockers.length) return;
    this.status.set('all');
    this.query.set('');
    this.category.set('');
    this.blocking.set(true);
    const index = (blockers.findIndex((segment) => segment.id === this.activeBlocker) + 1) % blockers.length;
    this.activeBlocker = blockers[index]!.id;
    this.pageIndex.set(Math.floor(index / PAGE_SIZE));
    requestAnimationFrame(() => {
      const row = [...this.host.nativeElement.querySelectorAll<HTMLElement>('[data-segment]')]
        .find((el) => el.dataset['segment'] === this.activeBlocker);
      row?.querySelector<HTMLElement>('.cell-btn')?.focus();
    });
  }

  protected async findSuggestion(id: string): Promise<void> {
    const projectId = this.wb.project().data?.id;
    if (!projectId) return;
    this.memory.set(null);
    const result = await this.core.suggestSegment(projectId, id).catch(() => ({}));
    if (this.wb.project().data?.id === projectId) this.memory.set({ id, ...result });
  }

  protected filterStatus(status: SegmentStatus | 'all' | 'ai-review'): void {
    this.status.set(status);
    this.pageIndex.set(0);
  }

  protected filterQuery(query: string): void {
    this.query.set(query);
    this.pageIndex.set(0);
  }

  protected changePage(step: number): void {
    const next = this.page() + step;
    if (next >= 0 && next < this.pageCount()) this.pageIndex.set(next);
  }

  protected onEnter(segment: EditorSegment, event: Event): void {
    if ((event as KeyboardEvent).shiftKey || (event as KeyboardEvent).isComposing) return;
    event.preventDefault();
    void this.commit(segment, (event.target as HTMLTextAreaElement).value);
  }

  protected tokens = splitTokens;
  protected issues(s: EditorSegment) {
    return (s.issues ?? checkTarget(s.source, s.target)).filter((issue) => issue.rule !== 'ai-review');
  }

  protected glossaryWarnings(segment: EditorSegment) {
    return segment.issues?.filter((issue) => issue.rule === 'glossary') ?? [];
  }

  protected visibleReview(segment: EditorSegment) {
    if (this.wb.projectIgnoredReviews().has(segment.id)) return undefined;
    return segment.issues?.find((issue) => issue.rule === 'ai-review');
  }

  protected async applyReview(segmentId: string, target: string, trigger: HTMLButtonElement): Promise<void> {
    const row = trigger.closest('.seg-row');
    if (await this.wb.editTarget(segmentId, target)) this.focusRow(row);
    else trigger.focus();
  }

  protected ignoreReview(segmentId: string, trigger: HTMLButtonElement): void {
    const row = trigger.closest('.seg-row');
    this.wb.ignoreReview(segmentId);
    this.focusRow(row);
  }

  protected restoreReviews(): void {
    this.wb.restoreReviews();
    this.focusRow(null);
  }

  private focusRow(row: Element | null): void {
    requestAnimationFrame(() => (row?.isConnected ? row.querySelector<HTMLElement>('.cell-btn') : this.filter()?.nativeElement)?.focus());
  }

  private previousRow: Element | null = null;
  private readonly filter = viewChild<ElementRef<HTMLInputElement>>('searchInput');

  protected startEdit(id: string, button: HTMLButtonElement): void {
    this.previousRow = button.closest('.seg-row');
    this.editing.set(id);
    requestAnimationFrame(() => this.input()?.nativeElement.focus());
  }

  protected endEdit(restoreFocus = true): void {
    const row = this.previousRow;
    this.editing.set(null);
    if (restoreFocus) this.focusRow(row);
  }

  protected async commit(s: EditorSegment, value: string, restoreFocus = true): Promise<void> {
    if (this.editing() !== s.id || this.wb.savingSegment()) return;
    if (value === s.target || await this.wb.editTarget(s.id, value)) {
      this.endEdit(restoreFocus);
    }
  }
}

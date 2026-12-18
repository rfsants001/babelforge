import { Component, ElementRef, computed, effect, untracked, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { SegmentCategory, SegmentStatus } from '@babelforge/contracts';
import { BfFailure, CoreService, type EditorSegment } from '../core/core.service';
import { checkTarget, splitTokens } from '../core/segments';
import { STATUSES, Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { TranslationReportForm } from './translation-report-form';
import { SegmentContextImage } from './segment-context-image';
import { StateView } from '../ui/state-view';

const PAGE_SIZE = 20;

@Component({
  selector: 'bf-editor',
  imports: [StateView, RouterLink, SegmentContextImage, TranslationReportForm],
  styles: [`
    .filters { flex: 1 1 100%; align-items: center; }
    .filters label { display: flex; align-items: center; gap: 6px; min-height: 40px; }
    .filters label:last-child { flex: 1 1 180px; }
    .filters input[type=search] { width: 100%; }
    .editor-review-tools { align-items: end; flex-wrap: wrap; margin-block-end: 1rem; }
    .editor-review-tools select { max-inline-size: min(36rem, 70vw); }
    .editor-review-tools p { margin-block: .6rem .25rem; }
    .segment-file { overflow-wrap: anywhere; font-size: 13px; margin: 4px 0 12px; }
    .cell-sp > .btn, .cell-dst > .btn { justify-self: start; }
    .cell-sp > .btn { padding-inline: 8px; }
    .cell-sp:has(bf-translation-report-form, details[open]) { grid-column: 1 / -1; max-width: 640px; }
    .cell-sp:has(bf-translation-report-form) { padding-top: 12px; border-top: 1px solid var(--bf-border); }
    .cell-sp:has(bf-translation-report-form) > .btn { border-color: var(--bf-accent); }
    .cell-src, .cell-st { padding-top: 8px; }
    @container content (max-width: 540px) {
      .filters label:first-child, .filters label:first-child select, .filters > select { width: 100%; }
      .editor-review-tools { gap: 8px; }
      .editor-review-tools p { margin: 0; }
      .editor-pages { justify-content: space-between; }
      .editor-pages span { flex-basis: 100%; order: -1; }
    }
    .review-target { margin-block: .5rem; }
    .reported-image { display: block; max-inline-size: min(100%, 48rem); block-size: auto; }
  `],
  template: `
    <header class="page-head">
      <div>
        <h1 tabindex="-1">{{ i18n.t('editor.title') }}</h1>
        <p class="sub">{{ i18n.t('editor.count') }}: {{ resultCount() }} / {{ wb.totalSegments() }}</p>
      </div>
      @if (wb.project().data && wb.totalSegments() > 0) {
        <div class="actions filters">
          <label>
            <span class="sr-only">{{ i18n.t('editor.filterStatus') }}</span>
            <select class="input" [value]="status()" (change)="filterStatus($any($event.target).value)" [attr.aria-label]="i18n.t('editor.filterStatus')">
              <option value="all">{{ i18n.t('editor.allStatuses') }}</option>
              <option value="needs-review">{{ i18n.t('editor.needsReview') }}</option>
              <option value="pending">{{ i18n.t('editor.pending') }}</option>
              <option value="possible-copy">{{ i18n.t('editor.possibleCopy') }}</option>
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
            <input #searchInput type="search" maxlength="200" class="input" [value]="query()" (input)="filterQuery($any($event.target).value)" [placeholder]="i18n.t('editor.search')" [attr.aria-label]="i18n.t('editor.search')" />
          </label>
        </div>
      }
    </header>

    @if (issue(); as current) {
      <section class="panel panel-copy" aria-labelledby="editor-issue-heading">
        <h2 id="editor-issue-heading">{{ i18n.t('report.inEditor') }} · {{ i18n.t('report.kind.' + current.report.kind) }}</h2>
        <p class="segment-text">{{ current.report.description }}</p>
        @if (current.report.patchVersion) {
          <p class="dim">{{ i18n.t('report.version', { version: current.report.patchVersion }) }}</p>
        }
        @if (current.report.patchRevision) {
          <p class="dim mono" [title]="current.report.patchRevision">{{ i18n.t('report.revision', { revision: current.report.patchRevision.slice(0, 8) }) }}</p>
        }
        @if (current.location.match !== 'exact') {
          <p role="status">{{ i18n.t('report.match.' + current.location.match) }}</p>
        }
        @if (current.report.image; as shot) {
          <details>
            <summary>{{ i18n.t('report.showImage') }}</summary>
            <img class="reported-image" [src]="'data:' + shot.mime + ';base64,' + shot.base64" [alt]="i18n.t('report.showImage')" />
          </details>
        }
        <button type="button" class="btn" (click)="closeReport()">{{ i18n.t('report.close') }}</button>
      </section>
    }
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
    } @else if (wb.totalSegments() === 0) {
      <bf-state kind="empty" title="editor.noSegments" />
    } @else {
      <div class="cta-row editor-review-tools">
        <label class="field">
          {{ i18n.t('editor.file') }}
          <select class="input" [value]="file()" (change)="filterFile($any($event.target).value)">
            <option value="">{{ i18n.t('editor.allFiles') }}</option>
            @for (path of files(); track path) { <option [value]="path">{{ path }}</option> }
          </select>
        </label>
        <button type="button" class="btn" [disabled]="reviewIsBusy() || !reviewable().length" (click)="nextReview()">
          {{ i18n.t('editor.nextReview') }}
        </button>
        <p class="dim" role="status">{{ i18n.t('editor.reviewCount', { count: i18n.number(reviewable().length) }) }}</p>
      </div>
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
        <div class="seg-grid" role="table" [attr.aria-rowcount]="resultCount() + 1" [attr.aria-label]="i18n.t('editor.title')">
          <div class="seg-row seg-head" role="row" aria-rowindex="1">
            <span role="columnheader">{{ i18n.t('editor.source') }}</span>
            <span role="columnheader">{{ i18n.t('editor.target') }}</span>
            <span role="columnheader">{{ i18n.t('editor.status') }}</span>
            <span role="columnheader">{{ i18n.t('editor.context') }}</span>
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
                @if (canReview(s)) {
                  <button type="button" class="btn review-target" [disabled]="reviewIsBusy()"
                          (click)="approve(s, $any($event.currentTarget))">{{ i18n.t('editor.approve') }}</button>
                }
                @if (s.sourceHash && s.status !== 'orphaned') {
                  <details>
                    <summary>{{ i18n.t('editor.newAlternative') }}</summary>
                    <p>{{ i18n.t('editor.alternativeHint', { provider: wb.project().data?.translation?.providerChain?.[0] ?? '' }) }}</p>
                    <button type="button" class="btn" [disabled]="reviewIsBusy() || !!asking()" (click)="askAi(s)">{{ i18n.t('editor.request') }}</button>
                    @if (asking() === s.id) { <p role="status">{{ i18n.t('state.loading') }}</p> }
                    @if (alternative(); as option) {
                      @if (option.id === s.id && option.hash === s.sourceHash && option.previous === s.target) {
                        @if (option.error) { <p role="alert">{{ i18n.t('error.' + option.error) }}</p> }
                        @if (option.target; as target) {
                          <p class="segment-text" role="status">{{ target }}</p>
                          <button #choose type="button" class="btn" [disabled]="reviewIsBusy()" (click)="applyReview(s.id, target, choose)">{{ i18n.t('review.apply') }}</button>
                        }
                      }
                    }
                  </details>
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
                <span class="cell-label" aria-hidden="true">{{ i18n.t('editor.context') }}</span>
                @if (wb.project().data; as project) {
                  <bf-segment-context-image [segmentKey]="project.id + ':' + s.id" />
                }
                @if (s.scene; as scene) { <p>{{ scene }}</p> }
                <p class="segment-file" [title]="s.file">{{ s.file }}</p>
                @if (wb.project().data; as project) {
                  <button type="button" class="btn" [attr.aria-expanded]="reporting() === s.id"
                          (click)="reporting.set(reporting() === s.id ? null : s.id)">{{ i18n.t('report.create') }}</button>
                  @if (reporting() === s.id) {
                    <bf-translation-report-form [patchId]="project.id" [segmentId]="s.id" [sourceHash]="s.sourceHash" />
                  }
                }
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
  private readonly route = inject(ActivatedRoute);
  protected readonly categories = ['menu', 'dialogue', 'description', 'other'] as const;
  protected readonly category = signal<SegmentCategory | ''>(this.categories.find(c => c === this.route.snapshot.queryParamMap.get('category')) ?? '');
  protected readonly blocking = signal(false);
  protected readonly memory = signal<{ id: string; target?: string | undefined } | null>(null);
  private activeBlocker = '';
  private activeReview = '';
  protected readonly file = signal(this.route.snapshot.queryParamMap.get('file') ?? '');
  protected readonly files = computed(() => this.wb.window()?.files ?? [...new Set(this.wb.segments().map((segment) => segment.file))].sort());
  protected readonly blockers = computed(() => this.wb.segments().filter((segment) => this.isBlocking(segment)));
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  protected readonly statuses = STATUSES;
  protected readonly pageSize = PAGE_SIZE;
  private readonly pageIndex = signal(0);
  protected readonly status = signal<SegmentStatus | 'all' | 'ai-review' | 'needs-review' | 'possible-copy' | 'pending'>(
    this.route.snapshot.queryParamMap.get('pending') ? 'pending' :
      this.route.snapshot.queryParamMap.get('copies') ? 'possible-copy' : 'all');
  private readonly router = inject(Router);
  protected readonly exact = signal(this.route.snapshot.queryParamMap.get('focus') ?? '');
  protected readonly query = signal((this.route.snapshot.queryParamMap.get('search') ?? this.route.snapshot.queryParamMap.get('segment') ?? '').slice(0, 200));
  protected readonly reporting = signal<string | null>(null);
  protected readonly issue = computed(() => {
    const item = this.wb.reportedIssue();
    return item?.location.project.id === this.wb.project().data?.id ? item : null;
  });
  private focusedReport = '';
  protected readonly editing = signal<string | null>(null);
  private readonly input = viewChild<ElementRef<HTMLTextAreaElement>>('editInput');

  protected readonly rows = computed(() => {
    const st = this.status();
    const q = this.query().trim().toLowerCase();
    const file = this.file();
    const exact = this.exact();
    const category = this.category();
    const blocking = this.blocking();
    return this.wb.segments().filter((segment) => {
      if (exact && segment.id !== exact) return false;
      if (file && segment.file !== file) return false;
      if (category && (segment.category ?? 'other') !== category) return false;
      if (blocking && !this.isBlocking(segment)) return false;
      if (st === 'possible-copy') return segment.status !== 'reviewed' && !!segment.issues?.some(i => i.rule === 'untranslated-copy');
      if (st === 'pending') return segment.status !== 'orphaned' && (!segment.target.trim() || this.isBlocking(segment) || !['translated', 'reviewed'].includes(segment.status));
      if (st === 'needs-review' && !this.canReview(segment)) return false;
      if (st === 'ai-review' && !this.visibleReview(segment)) return false;
      if (st !== 'all' && st !== 'needs-review' && st !== 'ai-review' && segment.status !== st) return false;
      return !q || [segment.id, segment.source, segment.target, segment.file, segment.scene, segment.speaker]
        .some((value) => value?.toLowerCase().includes(q));
    });
  });
  protected readonly reviewable = computed(() => this.rows().filter((segment) => this.canReview(segment)));
  protected readonly reviewIsBusy = computed(() => this.wb.savingSegment() || this.wb.job()?.state === 'running'
    || this.wb.jobAction() || this.editing() !== null);

  protected readonly resultCount = computed(() => this.wb.window()?.total ?? this.rows().length);
  protected readonly pageCount = computed(() => Math.ceil(this.resultCount() / PAGE_SIZE));
  protected readonly page = computed(() => Math.min(this.pageIndex(), Math.max(0, this.pageCount() - 1)));
  protected readonly visibleRows = computed(() => this.wb.remote() ? this.rows().slice(0, PAGE_SIZE)
    : this.rows().slice(this.page() * PAGE_SIZE, (this.page() + 1) * PAGE_SIZE));

  constructor() {
    effect((cleanup) => {
      const window = this.wb.window();
      if (!window) return;
      const status = this.status();
      const offset = this.page() * PAGE_SIZE;
      const search = this.query().trim();
      const file = this.file(), category = this.category(), exact = this.exact();
      const query = { offset, limit: PAGE_SIZE,
        ...(file ? { file } : {}), ...(category ? { category } : {}),
        ...(exact ? { exact } : {}), ...(search ? { search } : {}), ...(this.blocking() ? { blockingOnly: true } : {}),
        ...(status === 'all' ? {} : typeof status === 'string' && (status === 'ai-review' || status === 'needs-review'
          || status === 'possible-copy' || status === 'pending') ? { review: status } : { status }),
      };
      const key = (offset === 0 && Object.keys(query).length === 2) ? '' : JSON.stringify(query);
      if (key === window.key) return;
      const timer = setTimeout(() => untracked(() => void this.wb.loadWindow(query, key)), search ? 180 : 0);
      cleanup(() => { clearTimeout(timer); this.wb.cancelWindow(); });
    });
    effect(() => {
      const id = this.exact();
      if (id && id !== this.focusedReport && this.visibleRows().some((segment) => segment.id === id)) {
        this.focusedReport = id;
        this.focusSegment(id, '.cell-btn');
      }
    });
  }

  protected closeReport(): void {
    this.wb.reportedIssue.set(null);
    this.exact.set('');
    this.filterQuery('');
    void this.router.navigate([], { relativeTo: this.route, queryParams: { focus: null, search: null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  private isBlocking(s: EditorSegment): boolean {
    return s.status === 'blocked' || s.issues?.some((issue) => issue.severity === 'error') === true;
  }

  protected canReview(segment: EditorSegment): boolean {
    return (segment.status === 'translated' || segment.status === 'draft') && Boolean(segment.target.trim())
      && !(segment.issues ?? checkTarget(segment.source, segment.target)).some((issue) => issue.severity === 'error');
  }

  protected filterFile(file: string): void {
    this.file.set(file);
    this.activeReview = '';
    this.pageIndex.set(0);
  }

  protected nextReview(): void {
    const candidates = this.reviewable();
    if (this.reviewIsBusy() || !candidates.length) return;
    const index = (candidates.findIndex((segment) => segment.id === this.activeReview) + 1) % candidates.length;
    this.activeReview = candidates[index]!.id;
    this.focusSegment(this.activeReview, '.review-target');
  }

  protected async approve(segment: EditorSegment, trigger: HTMLButtonElement): Promise<void> {
    if (this.reviewIsBusy() || !this.canReview(segment)) return;
    const projectId = this.wb.project().data?.id;
    const candidates = this.reviewable();
    const index = candidates.findIndex((candidate) => candidate.id === segment.id);
    const next = candidates[index + 1] ?? (index > 0 ? candidates[0] : undefined);
    if (await this.wb.editTarget(segment.id, segment.target) && this.wb.project().data?.id === projectId) {
      this.activeReview = next?.id ?? '';
      if (next) this.focusSegment(next.id, '.review-target');
      else this.focusRow(trigger.closest('.seg-row'));
    }
  }

  private focusSegment(id: string, selector: string): void {
    const index = this.rows().findIndex((segment) => segment.id === id);
    if (index < 0) return;
    if (!this.wb.remote()) this.pageIndex.set(Math.floor(index / PAGE_SIZE));
    requestAnimationFrame(() => {
      const row = [...this.host.nativeElement.querySelectorAll<HTMLElement>('[data-segment]')]
        .find((element) => element.dataset['segment'] === id);
      row?.querySelector<HTMLElement>(selector)?.focus();
    });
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
    this.exact.set('');
    this.query.set('');
    this.category.set('');
    this.file.set('');
    this.blocking.set(true);
    const index = (blockers.findIndex((segment) => segment.id === this.activeBlocker) + 1) % blockers.length;
    this.activeBlocker = blockers[index]!.id;
    this.focusSegment(this.activeBlocker, '.cell-btn');
  }

  protected readonly asking = signal('');
  protected readonly alternative = signal<{ id: string; hash: string; previous: string; target?: string | undefined; error?: string } | null>(null);

  protected async askAi(s: EditorSegment): Promise<void> {
    const project = this.wb.project().data;
    if (!project || this.asking() || !s.sourceHash || this.reviewIsBusy()) return;
    const state = { id: s.id, hash: s.sourceHash, previous: s.target };
    this.asking.set(s.id);
    this.alternative.set(null);
    try {
      const { target } = await this.core.suggestSegment(project.id, s.id, s.sourceHash);
      if (this.wb.project().data?.id === project.id) this.alternative.set({ ...state, target });
    } catch (err) {
      this.alternative.set({ ...state, error: err instanceof BfFailure ? err.error.code : 'PROVIDER_UNAVAILABLE' });
    } finally { this.asking.set(''); }
  }

  protected async findSuggestion(id: string): Promise<void> {
    const projectId = this.wb.project().data?.id;
    if (!projectId) return;
    this.memory.set(null);
    const result = await this.core.suggestSegment(projectId, id).catch(() => ({}));
    if (this.wb.project().data?.id === projectId) this.memory.set({ id, ...result });
  }

  protected filterStatus(status: SegmentStatus | 'all' | 'ai-review' | 'needs-review' | 'possible-copy' | 'pending'): void {
    this.status.set(status);
    this.pageIndex.set(0);
  }

  protected filterQuery(query: string): void {
    this.exact.set('');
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

import { Component, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import type { GameInstall, InstalledTranslation as Translation, TranslationInstallState } from '@babelforge/contracts';
import { BfFailure, CoreService } from '../core/core.service';
import type { ErrorKey } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { TranslationReportForm } from './translation-report-form';

type Action = 'update' | 'restore';
type Confirmation = { action: Action; translation: Translation };

@Component({
  selector: 'bf-installed-translation',
  imports: [TranslationReportForm],
  template: `
    <details #panel (toggle)="panel.open && load()" class="install-panel">
      <summary>{{ i18n.t('installed.title') }}</summary>
      @if (busy()) { <p role="status">{{ i18n.t('installed.busy') }}</p> }
      @if (error(); as code) { <p role="alert">{{ i18n.t('error.' + code) }}</p> }
      @if (notice(); as done) { <p role="status">{{ i18n.t('installed.done.' + done) }}</p> }
      @if (state(); as current) {
        @if (current.recoveryRequired) { <p role="alert">{{ i18n.t('error.PATCH_RECOVERY_REQUIRED') }}</p> }
        @if (!current.installed.length && !current.recoveryRequired) { <p>{{ i18n.t('installed.empty') }}</p> }
        @if (current.busy) { <p>{{ i18n.t('installed.projectBusy') }}</p> }
        @for (item of current.installed; track item.patchId) {
          <section class="install-entry">
            <p><strong>{{ item.name ?? i18n.t('installed.unknownName') }}</strong> {{ item.version }}</p>
            @if (item.installedAt) { <p class="dim">{{ i18n.t('installed.date', { date: installedDate(item.installedAt) }) }}</p> }
            @if (item.revision) { <p class="dim mono" [title]="item.revision">{{ i18n.t('report.revision', { revision: item.revision.slice(0, 8) }) }}</p> }
            <p class="dim">{{ i18n.t('installed.integrity.' + item.integrity) }}</p>
            @if (item.conflicts?.length) {
              <details class="install-report">
                <summary>{{ i18n.t('installed.conflicts') }}</summary>
                <ul>
                  @for (conflict of item.conflicts; track conflict.path) {
                    <li>
                      <strong class="mono">{{ conflict.path }}</strong>
                      <p>{{ i18n.t('installed.conflict.' + conflict.kind) }}</p>
                      @if (conflict.expected) { <p class="hash mono">{{ i18n.t('installed.expected') }} {{ conflict.expected }}</p> }
                      @if (conflict.actual) { <p class="hash mono">{{ i18n.t('installed.actual') }} {{ conflict.actual }}</p> }
                    </li>
                  }
                </ul>
              </details>
            }
            <div class="actions">
              @if (item.canUpdate) {
                <button type="button" class="btn" [disabled]="busy() || current.busy || current.recoveryRequired"
                        (click)="ask('update', item)">{{ i18n.t('installed.update') }}</button>
              } @else if (item.name) { <span class="dim">{{ i18n.t('installed.needsProject') }}</span> }
              <button type="button" class="btn" [disabled]="busy() || current.busy || current.recoveryRequired || !item.name"
                      (click)="ask('restore', item)">{{ i18n.t('installed.restore') }}</button>
            </div>
            <details class="install-report">
              <summary>{{ i18n.t('report.create') }}</summary>
              <bf-translation-report-form [patchId]="item.patchId" [patchVersion]="item.version" [patchRevision]="item.revision" />
            </details>
          </section>
        }
        @if (current.installed.length || current.busy) {
          <button type="button" class="btn" [disabled]="busy()" (click)="load(true)">{{ i18n.t('installed.verify') }}</button>
        }
      } @else if (error()) {
        <button type="button" class="btn" [disabled]="busy()" (click)="load()">{{ i18n.t('common.retry') }}</button>
      }
    </details>
    <dialog #confirmation class="panel" aria-labelledby="install-confirm-heading" (close)="pending.set(null)">
      @if (pending(); as request) {
        <h2 id="install-confirm-heading">{{ i18n.t('installed.' + request.action) }}</h2>
        <p>{{ i18n.t('installed.confirm.' + request.action, { game: game().title }) }}</p>
        <div class="actions">
          <form method="dialog"><button type="submit" class="btn" autofocus>{{ i18n.t('project.cancel') }}</button></form>
          <button type="button" class="btn primary" (click)="confirm(request)">{{ i18n.t('installed.' + request.action) }}</button>
        </div>
      }
    </dialog>
  `,
  styles: [`
    :host { display: block; margin-block-start: 1rem; }
    summary { cursor: pointer; }
    .hash, li strong { overflow-wrap: anywhere; }
    .install-entry { padding-block: .75rem; border-block-end: 1px solid var(--line); }
    .install-report, .install-panel > button { margin-block-start: .75rem; }
    dialog { max-inline-size: min(28rem, 95vw); }
  `],
})
export class InstalledTranslation {
  readonly game = input.required<GameInstall>();
  protected readonly i18n = inject(I18nService);
  private readonly core = inject(CoreService);
  private readonly confirmation = viewChild.required<ElementRef<HTMLDialogElement>>('confirmation');
  protected readonly busy = signal(false);
  protected readonly error = signal<ErrorKey | null>(null);
  protected readonly state = signal<TranslationInstallState | null>(null);
  protected readonly notice = signal<Action | null>(null);
  protected readonly pending = signal<Confirmation | null>(null);

  protected installedDate(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString(this.i18n.lang());
  }

  protected async load(verify = false): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      this.state.set(await this.core.translationStatus(this.game().id, verify));
    } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'UNKNOWN');
    } finally {
      this.busy.set(false);
    }
  }

  protected ask(action: Action, translation: Translation): void {
    this.pending.set({ action, translation });
    this.confirmation().nativeElement.showModal();
  }

  protected async confirm({ action, translation }: Confirmation): Promise<void> {
    if (this.busy()) return;
    this.confirmation().nativeElement.close();
    this.busy.set(true);
    this.notice.set(null);
    this.error.set(null);
    const gameId = this.game().id;
    try {
      const state = action === 'update'
        ? await this.core.updateInstalledTranslation(gameId, translation.patchId)
        : await this.core.restoreInstalledTranslation(gameId, translation.patchId);
      this.state.set(state);
      this.notice.set(action);
    } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'UNKNOWN');
      if (this.error() === 'PATCH_CONFLICT' || this.error() === 'SOURCE_HASH_MISMATCH' || this.error() === 'BUILD_FAILED') {
        const details = await this.core.translationStatus(gameId, true).catch(() => null);
        if (details) this.state.set(details);
      }
    } finally {
      this.busy.set(false);
    }
  }
}

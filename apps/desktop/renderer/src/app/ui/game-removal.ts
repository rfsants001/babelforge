import { Component, ElementRef, afterNextRender, inject, Injector, input, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { BfFailure, CoreService, type GameRemovalInfo } from '../core/core.service';
import { Workbench, type ErrorKey } from '../core/workbench.service';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-game-removal',
  template: `
    <button #trigger class="btn" type="button" [attr.aria-expanded]="open()" (click)="toggle()">
      {{ i18n.t('remove.open') }}
    </button>
    @if (open()) {
      <div class="removal" (keydown.escape)="close()">
        <p>{{ i18n.t('remove.filesSafe') }}</p>
        @if (info(); as details) {
          @if (details.patchInstalled) { <p>{{ i18n.t('remove.patch') }}</p> }
          @if (details.jobRunning) { <p id="remove-running-{{ gameId() }}">{{ i18n.t('remove.running') }}</p> }
          <div class="actions">
            <button #keep class="btn" type="button" [disabled]="details.jobRunning || busy()" (click)="remove(false)">
              {{ i18n.t('remove.keep') }}
            </button>
            @if (details.hasProject) {
              <button class="btn danger" type="button" [disabled]="details.jobRunning || busy()" (click)="confirmDeletion()">
                {{ i18n.t('remove.delete') }}
              </button>
            }
          </div>
        } @else if (!error()) {
          <p role="status">{{ i18n.t('remove.checking') }}</p>
        }
        @if (error(); as code) { <p class="reason" role="alert">{{ i18n.t(code === 'JOB_ALREADY_RUNNING' ? 'remove.running' : 'error.' + code) }}</p> }
        <button class="btn" type="button" (click)="close()">{{ i18n.t('project.cancel') }}</button>
      </div>
    }
    <dialog #confirmation>
      <h2>{{ i18n.t('remove.delete') }}</h2>
      <p>{{ i18n.t('remove.confirm', { project: info()?.projectName ?? info()?.title ?? '' }) }}</p>
      <p>{{ i18n.t('remove.filesSafe') }}</p>
      <form method="dialog" class="actions" (submit)="$event.preventDefault()">
        <button #cancel autofocus class="btn" type="button" (click)="confirmation.close()">{{ i18n.t('project.cancel') }}</button>
        <button class="btn danger" type="button" (click)="confirmation.close(); remove(true)">{{ i18n.t('remove.confirmDelete') }}</button>
      </form>
    </dialog>
  `,
  styles: `
    :host { display: block; }
    .removal { display: grid; gap: 12px; margin-block: 12px 4px; }
    .removal > .btn { justify-self: start; }
    p { margin: 0; }
    dialog { width: min(480px, 90%); color: var(--bf-text); background: var(--bf-surface); border: 1px solid var(--bf-control); padding: 20px; }
    dialog p { margin-block: 12px; }
    dialog::backdrop { background: #0009; }
  `,
})
export class GameRemoval {
  readonly gameId = input.required<string>();
  protected readonly i18n = inject(I18nService);
  private readonly core = inject(CoreService);
  private readonly wb = inject(Workbench);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');
  private readonly keep = viewChild<ElementRef<HTMLButtonElement>>('keep');
  private readonly confirmation = viewChild.required<ElementRef<HTMLDialogElement>>('confirmation');
  private readonly cancel = viewChild.required<ElementRef<HTMLButtonElement>>('cancel');
  protected readonly open = signal(false);
  protected readonly busy = signal(false);
  protected readonly info = signal<GameRemovalInfo | null>(null);
  protected readonly error = signal<ErrorKey | null>(null);

  protected async toggle(): Promise<void> {
    if (this.open()) { this.close(); return; }
    this.open.set(true);
    this.info.set(null);
    this.error.set(null);
    try {
      this.info.set(await this.core.removeGamePreview(this.gameId()));
      afterNextRender(() => this.keep()?.nativeElement.focus(), { injector: this.injector });
    } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'UNKNOWN');
    }
  }

  protected close(): void {
    if (this.busy()) return;
    this.open.set(false);
    this.trigger()?.nativeElement.focus();
  }

  protected confirmDeletion(): void {
    const dialog = this.confirmation().nativeElement;
    dialog.showModal?.();
    if (!dialog.open) dialog.open = true;
    this.cancel().nativeElement.focus();
  }

  protected async remove(deleteProject: boolean): Promise<void> {
    const details = this.info();
    if (!details || this.busy() || details.jobRunning) return;
    const selected = this.wb.selected()?.id === details.gameId;
    this.busy.set(true);
    try {
      await this.wb.removeGame(details.gameId, details.title, deleteProject);
      if (selected) await this.router.navigate(['/library']);
    } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'UNKNOWN');
    } finally {
      this.busy.set(false);
    }
  }
}

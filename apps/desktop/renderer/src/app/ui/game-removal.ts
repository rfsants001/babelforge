import { Component, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { BfFailure, CoreService, type GameRemovalInfo } from '../core/core.service';
import { Workbench, type ErrorKey } from '../core/workbench.service';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-game-removal',
  templateUrl: './game-removal.html',
  styleUrl: './game-removal.css',
})
export class GameRemoval {
  readonly gameId = input.required<string>();
  readonly title = input('');
  readonly iconOnly = input(false);
  protected readonly i18n = inject(I18nService);
  private readonly core = inject(CoreService);
  private readonly wb = inject(Workbench);
  private readonly router = inject(Router);
  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('confirmation');
  private readonly cancel = viewChild.required<ElementRef<HTMLButtonElement>>('cancel');
  protected readonly info = signal<GameRemovalInfo | null>(null);
  protected readonly error = signal<ErrorKey | null>(null);
  protected readonly busy = signal(false);
  protected readonly clearLegacy = signal(false);
  protected readonly deleteProject = signal(false);

  protected async open(): Promise<void> {
    this.info.set(null);
    this.error.set(null);
    this.deleteProject.set(false);
    this.clearLegacy.set(false);
    this.dialog().nativeElement.showModal();
    this.cancel().nativeElement.focus();
    try {
      this.info.set(await this.core.removeGamePreview(this.gameId()));
    } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'UNKNOWN');
    }
  }

  protected close(): void {
    if (this.busy()) return;
    this.dialog().nativeElement.close();
    this.trigger().nativeElement.focus();
  }

  protected async remove(): Promise<void> {
    const details = this.info();
    if (!details || this.busy() || details.jobRunning) return;
    const selected = this.wb.selected()?.id === details.gameId;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.wb.removeGame(details.gameId, details.title, details.hasProject && this.deleteProject(), this.deleteProject() && this.clearLegacy());
      if (selected) await this.router.navigate(['/library']);
    } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'UNKNOWN');
    } finally {
      this.busy.set(false);
    }
  }
}

import { Component, ElementRef, afterNextRender, computed, effect, inject, Injector, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { GlossaryEntry } from '../core/core.service';
import { GlossaryStore, termKey } from '../core/glossary.service';
import { Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';
import { StateView } from '../ui/state-view';
import { GlossaryForm } from './glossary-form';

type Edit = { entry: GlossaryEntry; mode: 'add' | 'edit' | 'suggestion'; original?: string };

@Component({
  selector: 'bf-glossary',
  imports: [RouterLink, StateView, GlossaryForm],
  templateUrl: './glossary.html',
  styleUrl: './glossary.css',
})
export class Glossary {
  protected readonly i18n = inject(I18nService);
  protected readonly wb = inject(Workbench);
  private readonly store = inject(GlossaryStore);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  protected readonly session = computed(() => {
    const project = this.wb.project().data;
    return project ? this.store.session(project.id) : null;
  });
  protected readonly saved = computed(() => this.session()?.data()?.glossary ?? []);
  protected readonly suggestions = computed(() => {
    const session = this.session();
    const existing = new Set(this.saved().map((entry) => termKey(entry.term)));
    return (session?.data()?.suggestions ?? []).filter((entry) =>
      !existing.has(termKey(entry.term)) && !session?.discarded().has(termKey(entry.term)));
  });
  protected readonly busy = computed(() => Boolean(this.session()?.pending()) || this.wb.job()?.state === 'running' || this.wb.jobAction());
  protected readonly selection = signal<ReadonlySet<string>>(new Set());
  protected readonly edit = signal<Edit | null>(null);
  protected readonly fieldError = signal(false);
  protected readonly removal = signal<GlossaryEntry | null>(null);
  private trigger: HTMLElement | null = null;

  constructor() {
    effect(() => {
      const project = this.wb.project().data;
      if (project && !this.store.session(project.id).data() && !this.store.session(project.id).error()) {
        void this.store.load(project.id);
      }
    });
  }

  protected reload(projectId: string): void {
    void this.store.load(projectId);
  }

  protected async suggest(projectId: string, providerId: string): Promise<void> {
    if (this.busy()) return;
    this.selection.set(new Set());
    await this.store.suggest(projectId, providerId);
  }

  protected select(term: string, chosen: boolean): void {
    this.selection.update((old) => {
      const next = new Set(old);
      if (chosen) next.add(term);
      else next.delete(term);
      return next;
    });
  }

  protected async accept(projectId: string, all: boolean): Promise<void> {
    if (this.busy()) return;
    const terms = this.suggestions().map((entry) => entry.term).filter((term) => all || this.selection().has(term));
    if (await this.store.accept(projectId, terms)) {
      this.selection.set(new Set());
      this.trigger = null;
      this.restoreFocus();
    }
  }

  protected discard(projectId: string, entry: GlossaryEntry, trigger: HTMLElement): void {
    this.trigger = trigger;
    this.store.discard(projectId, [entry.term]);
    this.select(entry.term, false);
    this.restoreFocus();
  }

  protected restore(projectId: string): void {
    this.store.restore(projectId);
    this.trigger = null;
    this.restoreFocus();
  }

  protected begin(mode: Edit['mode'], trigger: HTMLElement, entry?: GlossaryEntry): void {
    this.trigger = trigger;
    this.removal.set(null);
    this.fieldError.set(false);
    this.edit.set(entry ? { mode, entry, original: entry.term } : { mode, entry: { term: '', kind: 'other', caseSensitive: false } });
  }

  protected finish(): void {
    this.edit.set(null);
    this.removal.set(null);
    this.restoreFocus();
  }

  private restoreFocus(): void {
    afterNextRender(() => (this.trigger?.isConnected ? this.trigger : this.heading()?.nativeElement)?.focus(), { injector: this.injector });
  }

  protected async save(projectId: string, entry: GlossaryEntry): Promise<void> {
    const edit = this.edit();
    if (!edit || this.busy()) return;
    const entries = this.saved().filter((existing) => edit.mode !== 'edit' || existing.term !== edit.original);
    this.fieldError.set(entries.some((existing) => termKey(existing.term) === termKey(entry.term)));
    if (this.fieldError()) return;
    if (await this.store.save(projectId, [...entries, entry])) this.finish();
    else if (this.session()?.error()?.code === 'VALIDATION_FAILED') this.fieldError.set(true);
  }

  protected confirmRemoval(entry: GlossaryEntry, trigger: HTMLElement): void {
    this.trigger = trigger;
    this.edit.set(null);
    this.removal.set(entry);
  }

  protected async remove(projectId: string): Promise<void> {
    if (this.busy()) return;
    const entry = this.removal();
    if (entry && await this.store.save(projectId, this.saved().filter((item) => item.term !== entry.term))) this.finish();
  }
}

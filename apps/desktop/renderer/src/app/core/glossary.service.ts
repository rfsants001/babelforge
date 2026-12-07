import { Injectable, inject, signal } from '@angular/core';
import { BfFailure, CoreService, type GlossaryEntry, type GlossaryState } from './core.service';
import type { ErrorKey } from './workbench.service';

type Action = 'load' | 'suggest' | 'accept' | 'save';

class GlossarySession {
  readonly data = signal<GlossaryState | null>(null);
  readonly pending = signal<Action | null>(null);
  readonly notice = signal<'suggested' | 'accepted' | 'saved' | 'discarded' | null>(null);
  readonly error = signal<{ action: Action; code: ErrorKey } | null>(null);
  readonly discarded = signal<ReadonlySet<string>>(new Set());
}

export function termKey(term: string): string {
  return term.trim().toLowerCase();
}

@Injectable({ providedIn: 'root' })
export class GlossaryStore {
  private readonly core = inject(CoreService);
  private readonly sessions = new Map<string, GlossarySession>();

  session(projectId: string): GlossarySession {
    let session = this.sessions.get(projectId);
    if (!session) {
      session = new GlossarySession();
      this.sessions.set(projectId, session);
    }
    return session;
  }

  load(projectId: string): Promise<boolean> {
    return this.run(projectId, 'load', async (session) => session.data.set(await this.core.listGlossary(projectId)));
  }

  suggest(projectId: string, providerId: string): Promise<boolean> {
    return this.run(projectId, 'suggest', async (session) => {
      const { suggestions } = await this.core.suggestGlossary(projectId, providerId);
      session.data.update((data) => ({ glossary: data?.glossary ?? [], suggestions, suggestedBy: providerId }));
      session.discarded.set(new Set());
      session.notice.set('suggested');
    });
  }

  accept(projectId: string, terms: string[]): Promise<boolean> {
    if (!terms.length) return Promise.resolve(false);
    return this.run(projectId, 'accept', async (session) => {
      const accepted = await this.core.acceptGlossary(projectId, terms);
      const selected = new Set(terms.map(termKey));
      session.data.update((data) => ({
        glossary: [...(data?.glossary ?? []), ...accepted.added],
        suggestions: (data?.suggestions ?? []).filter((entry) => !selected.has(termKey(entry.term))),
      }));
      session.notice.set('accepted');
    });
  }

  save(projectId: string, entries: GlossaryEntry[]): Promise<boolean> {
    return this.run(projectId, 'save', async (session) => {
      const glossary = await this.core.saveGlossary(projectId, entries);
      session.data.update((data) => ({ glossary, suggestions: data?.suggestions ?? [] }));
      session.notice.set('saved');
    });
  }

  discard(projectId: string, terms: string[]): void {
    const session = this.session(projectId);
    session.discarded.update((termsAlreadyDiscarded) => new Set([...termsAlreadyDiscarded, ...terms.map(termKey)]));
    session.notice.set('discarded');
  }

  restore(projectId: string): void {
    const session = this.session(projectId);
    session.discarded.set(new Set());
    session.notice.set(null);
  }

  private async run(projectId: string, action: Action, perform: (session: GlossarySession) => Promise<void>): Promise<boolean> {
    const session = this.session(projectId);
    if (session.pending()) return false;
    session.pending.set(action);
    session.error.set(null);
    session.notice.set(null);
    try {
      await perform(session);
      return true;
    } catch (error) {
      session.error.set({ action, code: error instanceof BfFailure ? error.error.code : 'UNKNOWN' });
      return false;
    } finally {
      session.pending.set(null);
    }
  }
}

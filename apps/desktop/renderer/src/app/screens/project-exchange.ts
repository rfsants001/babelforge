import { Component, inject, input, linkedSignal, signal } from '@angular/core';
import type { ExchangeDocument, ExchangeFormat, ExchangeSummary } from '@babelforge/contracts';
import { BfFailure, CoreService } from '../core/core.service';
import { Workbench } from '../core/workbench.service';
import { I18nService } from '../i18n.service';

const XLIFF = 'urn:oasis:names:tc:xliff:document:2.0';
const BABELFORGE = 'urn:babelforge:exchange:1';

function unitText(target: Element, original: Element | undefined): string {
  const equivalents = new Map(original
    ? [...original.getElementsByTagNameNS(XLIFF, 'ph')].map((item) => [item.getAttribute('id'), item.getAttribute('equiv')])
    : []);
  let result = '';
  for (const child of target.childNodes) {
    if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) result += child.textContent ?? '';
    else if (child instanceof Element && child.namespaceURI === XLIFF && child.localName === 'ph') {
      const fromSource = equivalents.get(child.getAttribute('id'));
      const fromTarget = child.getAttribute('equiv');
      if (fromSource && fromTarget && fromSource !== fromTarget) throw new Error('XLIFF placeholder changed');
      const literal = fromSource ?? fromTarget;
      if (!literal) throw new Error('missing XLIFF placeholder equivalent');
      result += literal;
    } else throw new Error('unsupported XLIFF content');
  }
  return result;
}

/** Import only Babelforge review files. The main process verifies source hashes and target constraints. */
export async function parseExchange(content: string): Promise<ExchangeDocument> {
  const { ExchangeDocumentSchema } = await import('@babelforge/contracts');
  const text = content.trimStart();
  if (!text.startsWith('<')) return ExchangeDocumentSchema.parse(JSON.parse(text));
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('unsupported XML declaration');
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  const root = xml.documentElement;
  const file = root.getElementsByTagNameNS(XLIFF, 'file')[0];
  if (root.namespaceURI !== XLIFF || root.localName !== 'xliff' || !file) throw new Error('invalid XLIFF');
  const entries = [...file.getElementsByTagNameNS(XLIFF, 'unit')].flatMap((unit) => {
    const target = unit.getElementsByTagNameNS(XLIFF, 'target')[0];
    if (!target) return [];
    const original = unit.getElementsByTagNameNS(XLIFF, 'source')[0];
    const text = unitText(target, original);
    return text ? [{ id: unit.getAttribute('name'), sourceHash: unit.getAttributeNS(BABELFORGE, 'hash'), reviewed: false, target: text }] : [];
  });
  return ExchangeDocumentSchema.parse({
    version: 1, format: 'review', build: file.getAttributeNS(BABELFORGE, 'build'), adapterId: file.getAttributeNS(BABELFORGE, 'adapter'),
    sourceLang: root.getAttribute('srcLang'), targetLang: root.getAttribute('trgLang'), entries,
  });
}

@Component({
  selector: 'bf-project-exchange',
  template: `
    <details class="panel panel-copy">
      <summary>{{ i18n.t("exchange.title") }}</summary>
      <p>{{ i18n.t("exchange.hint") }}</p>
      <div class="actions">
        <button class="btn" type="button" (click)="export('backup')" [disabled]="busy() || working()">{{ i18n.t("exchange.backup") }}</button>
        <button class="btn" type="button" (click)="export('review')" [disabled]="busy() || working()">{{ i18n.t("exchange.review") }}</button>
      </div>
      <div class="field">
        <label for="project-exchange-file">{{ i18n.t("exchange.import") }}</label>
        <input id="project-exchange-file" type="file" accept=".bfproj,.xlf,.xliff" (change)="select($event)" [disabled]="busy() || working()" />
      </div>
      @if (summary(); as result) {
        <dl class="facts" aria-live="polite">
          <dt>{{ i18n.t("exchange.applicable") }}</dt><dd>{{ result.applicable }}</dd>
          <dt>{{ i18n.t("exchange.conflicts") }}</dt><dd>{{ result.conflicts }}</dd>
          <dt>{{ i18n.t("exchange.skipped") }}</dt><dd>{{ result.skipped }}</dd>
          <dt>{{ i18n.t("exchange.glossary") }}</dt><dd>{{ result.glossaryAdded }}</dd>
        </dl>
        @if (pending()) { <button class="btn primary" type="button" (click)="apply()" [disabled]="busy() || working()">{{ i18n.t("exchange.apply") }}</button> }
      }
      @if (path(); as file) { <p role="status">{{ i18n.t("exchange.saved") }} <span class="mono">{{ file }}</span></p> }
      @if (working()) { <p role="status">{{ i18n.t("state.loading") }}</p> }
      @if (error(); as issue) { <p role="alert">{{ i18n.t("error." + issue) }}</p> }
    </details>
  `,
})
export class ProjectExchange {
  readonly projectId = input.required<string>();
  readonly busy = input.required<boolean>();
  protected readonly i18n = inject(I18nService);
  private readonly core = inject(CoreService);
  private readonly wb = inject(Workbench);
  protected readonly working = signal(false);
  protected readonly path = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly summary = linkedSignal<ExchangeSummary | null>(() => { this.projectId(); return null; });
  protected readonly pending = linkedSignal<ExchangeDocument | null>(() => { this.projectId(); return null; });

  private async execute(work: () => Promise<void>): Promise<void> {
    this.working.set(true);
    this.error.set(null);
    try { await work(); } catch (error) {
      this.error.set(error instanceof BfFailure ? error.error.code : 'VALIDATION_FAILED');
    } finally { this.working.set(false); }
  }

  protected export(format: ExchangeFormat): Promise<void> {
    const id = this.projectId();
    return this.execute(async () => {
      const folder = await this.core.pickFolder(this.i18n.t('exchange.title'));
      if (folder) this.path.set((await this.core.exportProject(id, folder, format)).path);
    });
  }

  protected select(event: Event): Promise<void> {
    const id = this.projectId(), input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    this.pending.set(null);
    this.summary.set(null);
    return this.execute(async () => {
      if (!file) return;
      const { MAX_EXCHANGE_BYTES } = await import('@babelforge/contracts');
      if (!file.size || file.size > MAX_EXCHANGE_BYTES) throw new Error('invalid file size');
      const document = await parseExchange(await file.text());
      const preview = await this.core.importProject(id, document, false);
      if (this.projectId() !== id) return;
      this.summary.set(preview);
      this.pending.set(document);
    });
  }

  protected apply(): Promise<void> {
    const id = this.projectId(), document = this.pending();
    return this.execute(async () => {
      if (!document) return;
      this.summary.set(await this.core.importProject(id, document, true));
      this.pending.set(null);
      await this.wb.loadSegments(id);
    });
  }
}

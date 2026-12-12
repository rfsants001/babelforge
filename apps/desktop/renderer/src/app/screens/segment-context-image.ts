import { Component, inject, input, linkedSignal, signal } from '@angular/core';
import { I18nService } from '../i18n.service';

async function contextImage(key: string, next?: string | null): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('babelforge-editor-context', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('images');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('images', next === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('images');
      const result = next === undefined ? store.get(key) : next === null ? store.delete(key) : store.put(next, key);
      tx.oncomplete = () => { db.close(); resolve(next === undefined && typeof result.result === 'string' ? result.result : undefined); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

@Component({
  selector: 'bf-segment-context-image',
  template: `
    <details (toggle)="load($event)">
      <summary>{{ i18n.t("editor.contextImage") }}</summary>
      @if (image(); as source) {
        <img [src]="source" [alt]="i18n.t('editor.contextImage')" style="max-inline-size: 100%; max-block-size: 240px" />
        <button class="btn" type="button" (click)="remove()">{{ i18n.t("editor.removeImage") }}</button>
      }
      <label class="field">
        <span>{{ i18n.t("editor.attachImage") }}</span>
        <input type="file" accept="image/png,image/jpeg" (change)="attach($event)" />
      </label>
      @if (error()) { <p role="alert">{{ i18n.t("editor.imageError") }}</p> }
    </details>
  `,
})
export class SegmentContextImage {
  readonly segmentKey = input.required<string>();
  protected readonly i18n = inject(I18nService);
  protected readonly image = linkedSignal<string | null>(() => { this.segmentKey(); return null; });
  protected readonly error = signal(false);

  protected async load(event: Event): Promise<void> {
    if (!(event.currentTarget as HTMLDetailsElement).open) return;
    const key = this.segmentKey();
    try {
      const image = await contextImage(key);
      if (this.segmentKey() === key) this.image.set(image ?? null);
    } catch { this.error.set(true); }
  }

  protected async attach(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const key = this.segmentKey();
    this.error.set(false);
    try {
      if (!file.size || file.size > 2_000_000 || !['image/png', 'image/jpeg'].includes(file.type)) throw new Error('invalid image');
      const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
      if (file.type === 'image/png' ? ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => header[i] === byte)
        : header[0] !== 255 || header[1] !== 216 || header[2] !== 255) throw new Error('invalid image format');
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      await contextImage(key, data);
      if (this.segmentKey() === key) this.image.set(data);
    } catch { this.error.set(true); }
  }

  protected async remove(): Promise<void> {
    const key = this.segmentKey();
    try {
      await contextImage(key, null);
      if (this.segmentKey() === key) this.image.set(null);
      this.error.set(false);
    } catch { this.error.set(true); }
  }
}

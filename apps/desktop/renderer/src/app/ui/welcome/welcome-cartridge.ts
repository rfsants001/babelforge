import { Component, DestroyRef, afterNextRender, ElementRef, inject, signal, viewChild } from '@angular/core';
import { I18nService } from '../../i18n.service';
import { createCartridgeRenderer } from './welcome-art';

@Component({
  selector: 'bf-welcome-cartridge',
  template: `
    <canvas #art width="672" height="374" role="img" [attr.aria-label]="i18n.t('welcome.cartridge')"></canvas>
    <button type="button" (click)="setMotion(!playing())">{{ i18n.t(playing() ? 'welcome.pause' : 'welcome.animate') }}</button>
  `,
  styles: `
    :host { display: grid; justify-items: center; min-width: 0; }
    canvas { display: block; width: min(100%, 440px); height: auto; background: radial-gradient(ellipse, #9a4b2537, transparent 65%); }
    button { min-height: 44px; background: transparent; border: 0; color: var(--bf-text-dim); font: 12px var(--bf-mono); cursor: pointer; text-decoration: underline; text-underline-offset: .25em; }
  `,
})
export class WelcomeCartridge {
  protected readonly i18n = inject(I18nService);
  protected readonly playing = signal(false);
  private readonly art = viewChild.required<ElementRef<HTMLCanvasElement>>('art');
  private draw?: (time: number) => void;
  private frame = 0;
  private last = 0;
  private elapsed = 220;

  constructor() {
    const destroy = inject(DestroyRef);
    afterNextRender(() => {
      this.draw = createCartridgeRenderer(this.art().nativeElement);
      if (!this.draw) return;
      this.draw(this.elapsed);
      const reduced = matchMedia('(prefers-reduced-motion: reduce)');
      const onPreference = (event: MediaQueryListEvent) => this.setMotion(!event.matches);
      this.setMotion(!reduced.matches);
      reduced.addEventListener('change', onPreference);
      destroy.onDestroy(() => {
        cancelAnimationFrame(this.frame);
        reduced.removeEventListener('change', onPreference);
      });
    });
  }

  protected setMotion(enabled: boolean): void {
    cancelAnimationFrame(this.frame);
    this.playing.set(enabled);
    this.last = 0;
    if (enabled) this.frame = requestAnimationFrame(this.animate);
  }

  private readonly animate = (now: number): void => {
    if (!this.last) this.last = now;
    if (now - this.last >= 42) {
      this.elapsed += Math.min(now - this.last, 84);
      this.last = now;
      this.draw?.(this.elapsed);
    }
    this.frame = requestAnimationFrame(this.animate);
  };
}

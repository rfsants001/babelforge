import { Component, ElementRef, Injector, afterNextRender, inject, output, signal, viewChild } from '@angular/core';
import { I18nService } from '../../i18n.service';
import { WelcomeCartridge } from './welcome-cartridge';
import { WelcomeComparison } from './welcome-comparison';

@Component({
  selector: 'bf-welcome',
  imports: [WelcomeCartridge, WelcomeComparison],
  templateUrl: './welcome.html',
  styleUrl: './welcome.css',
})
export class Welcome {
  protected readonly i18n = inject(I18nService);
  protected readonly stages = ['intro', 'compare', 'workflow'] as const;
  protected readonly steps = ['add', 'translate', 'export'] as const;
  protected readonly slide = signal(0);
  private readonly injector = inject(Injector);
  private readonly stageContent = viewChild.required<ElementRef<HTMLElement>>('stageContent');
  private readonly title = viewChild.required<ElementRef<HTMLHeadingElement>>('title');
  readonly dismiss = output<void>();

  protected goTo(index: number): void {
    if (index === this.slide()) return;
    this.slide.set(index);
    afterNextRender(() => {
      this.title().nativeElement.focus();
      if (!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        this.stageContent().nativeElement.animate?.(
          [{ opacity: 0.45, transform: 'translateX(8px)' }, { opacity: 1, transform: 'none' }],
          { duration: 260, easing: 'ease-out' },
        );
      }
    }, { injector: this.injector });
  }

  protected next(): void {
    if (this.slide() === this.stages.length - 1) this.dismiss.emit();
    else this.goTo(this.slide() + 1);
  }
}

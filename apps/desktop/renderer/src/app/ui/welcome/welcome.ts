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
  protected readonly backwards = signal(false);
  private readonly title = viewChild.required<ElementRef<HTMLHeadingElement>>('title');
  readonly dismiss = output<void>();

  protected goTo(index: number): void {
    if (index === this.slide()) return;
    this.backwards.set(index < this.slide());
    this.slide.set(index);
    afterNextRender(() => {
      this.title().nativeElement.focus();
    }, { injector: this.injector });
  }

  protected next(): void {
    if (this.slide() === this.stages.length - 1) this.dismiss.emit();
    else this.goTo(this.slide() + 1);
  }
}

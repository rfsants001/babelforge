import { Component, ElementRef, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { I18nService } from '../../i18n.service';
import { drawExampleScene } from './welcome-art';

@Component({
  selector: 'bf-welcome-comparison',
  templateUrl: './welcome-comparison.html',
  styleUrl: './welcome-comparison.css',
})
export class WelcomeComparison {
  protected readonly i18n = inject(I18nService);
  protected readonly split = signal(49);
  protected readonly showOriginal = computed(() => this.split() >= 30);
  protected readonly showTranslation = computed(() => this.split() <= 70);
  protected readonly position = computed(() => this.i18n.t('welcome.splitPosition', {
    original: this.split(),
    translation: 100 - this.split(),
  }));
  private readonly scene = viewChild.required<ElementRef<HTMLCanvasElement>>('scene');

  constructor() {
    afterNextRender(() => drawExampleScene(this.scene().nativeElement));
  }
}

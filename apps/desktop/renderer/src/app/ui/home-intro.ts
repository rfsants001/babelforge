import { Component, inject, input, output } from '@angular/core';
import { I18nService } from '../i18n.service';
import { TranslationPreview } from './translation-preview';

@Component({
  selector: 'bf-home-intro',
  imports: [TranslationPreview],
  templateUrl: './home-intro.html',
  styleUrl: './home-intro.css',
})
export class HomeIntro {
  protected readonly i18n = inject(I18nService);
  readonly adding = input.required<boolean>();
  readonly busy = input.required<boolean>();
  readonly addFolder = output<HTMLButtonElement>();
}

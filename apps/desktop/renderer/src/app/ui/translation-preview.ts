import { Component, inject } from '@angular/core';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-translation-preview',
  templateUrl: './translation-preview.html',
  styleUrl: './translation-preview.css',
})
export class TranslationPreview {
  protected readonly i18n = inject(I18nService);
}

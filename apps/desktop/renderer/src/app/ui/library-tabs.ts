import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { I18nService } from '../i18n.service';

@Component({
  selector: 'bf-library-tabs',
  imports: [RouterLink, RouterLinkActive],
  styleUrl: './library-tabs.css',
  template: `
    <nav class="library-tabs" [attr.aria-label]="i18n.t('library.sections')">
      <a routerLink="/library" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }" ariaCurrentWhenActive="page">
        <svg class="pixel-icon" aria-hidden="true"><use href="brand/pixel-icons.svg#i-monitor" /></svg>
        {{ i18n.t('library.pcGames') }}
      </a>
      <a routerLink="/library/retro" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }" ariaCurrentWhenActive="page">
        <svg class="pixel-icon" aria-hidden="true"><use href="brand/pixel-icons.svg#i-gamepad" /></svg>
        {{ i18n.t('library.retroGames') }}
      </a>
    </nav>
  `,
})
export class LibraryTabs {
  protected readonly i18n = inject(I18nService);
}

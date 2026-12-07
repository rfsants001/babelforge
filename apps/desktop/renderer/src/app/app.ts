import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Workbench } from './core/workbench.service';
import { I18nService, type Lang } from './i18n.service';
import { SCREENS } from './screens';

@Component({
  selector: 'bf-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly i18n = inject(I18nService);
  protected readonly screens = SCREENS;
  /** Telas do MVP; as outras aparecem esmaecidas na navegação. */
  protected readonly mvp = new Set<string>(['library', 'compatibility', 'projects', 'editor', 'logs', 'export']);

  constructor() {
    // Instancia cedo para o stream de logs capturar eventos antes da tela de Logs abrir.
    inject(Workbench);
  }

  protected onLang(event: Event): void {
    this.i18n.setLang((event.target as HTMLSelectElement).value as Lang);
  }
}

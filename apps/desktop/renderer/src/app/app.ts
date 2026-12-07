import { Component, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Workbench } from './core/workbench.service';
import { I18nService, type Lang } from './i18n.service';
import { Library } from './screens/library';
import type { ScreenId } from './screens';

@Component({
  selector: 'bf-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly home = signal(true);
  protected readonly i18n = inject(I18nService);
  protected readonly screens: readonly ScreenId[] = ['library', 'compatibility', 'projects', 'editor', 'export'];

  protected onScreen(component: unknown, main: HTMLElement): void {
    this.home.set(component instanceof Library && component.home());
    requestAnimationFrame(() => this.focusMain(main));
  }

  protected focusMain(main: HTMLElement): void {
    const heading = main.querySelector<HTMLElement>('h1') ?? main;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView?.({ block: 'start' });
  }

  constructor() {
    // Instancia cedo para o stream de logs capturar eventos antes da tela de Logs abrir.
    inject(Workbench);
  }

  protected onLang(event: Event): void {
    this.i18n.setLang((event.target as HTMLSelectElement).value as Lang);
  }
}

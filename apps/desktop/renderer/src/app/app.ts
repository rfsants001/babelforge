import { Component, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Workbench } from './core/workbench.service';
import { I18nService, type Lang } from './i18n.service';

@Component({
  selector: 'bf-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly i18n = inject(I18nService);
  protected readonly compact = signal(window.innerWidth <= 710);
  protected readonly primary = [
    { id: 'home', key: 'shell.home', icon: 'home' },
    { id: 'library', key: 'nav.library', icon: 'gamepad' },
    { id: 'compatibility', key: 'nav.compatibility', icon: 'check-shield' },
    { id: 'projects', key: 'nav.projects', icon: 'folder' },
    { id: 'editor', key: 'nav.editor', icon: 'edit' },
    { id: 'export', key: 'nav.export', icon: 'download' },
  ];
  protected readonly settings = [
    { id: 'providers', key: 'nav.providers', icon: 'cpu' },
    { id: 'logs', key: 'nav.logs', icon: 'terminal' },
  ];

  protected onScreen(main: HTMLElement): void {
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

import { DOCUMENT, Component, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Workbench } from './core/workbench.service';
import { I18nService, type Lang } from './i18n.service';
import { Welcome } from './ui/welcome/welcome';

export const WELCOME_SEEN_KEY = 'babelforge.welcome-seen';

@Component({
  selector: 'bf-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Welcome],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  private readonly window = inject(DOCUMENT).defaultView;
  private readonly router = inject(Router);
  protected readonly showWelcome = signal(this.shouldShowWelcome());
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

  private shouldShowWelcome(): boolean {
    const hash = this.window?.location.hash;
    if (hash && hash !== '#/' && hash !== '#/home') return false;
    try {
      return this.window?.localStorage.getItem(WELCOME_SEEN_KEY) !== '1';
    } catch {
      // Keep access to the app when storage is unavailable.
      return true;
    }
  }

  protected dismissWelcome(): void {
    try {
      this.window?.localStorage.setItem(WELCOME_SEEN_KEY, '1');
    } catch {
      // Dismiss for this session even if the preference cannot be saved.
    }
    this.showWelcome.set(false);
    void this.router.navigateByUrl('/home', { replaceUrl: true });
  }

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

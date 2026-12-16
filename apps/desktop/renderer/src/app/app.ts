import { DOCUMENT, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Workbench } from './core/workbench.service';
import { I18nService, type Lang } from './i18n.service';
import { Welcome } from './ui/welcome/welcome';

interface MenuItem { id: string; key: string; icon: string; label?: string }

export const WELCOME_SEEN_KEY = 'babelforge.welcome-seen';

@Component({
  selector: 'bf-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Welcome],
  templateUrl: './app.html',
  styleUrl: './app.css',
  host: { '(window:resize)': 'resize()', '(document:keydown.escape)': 'closeMenu()' },
})
export class App {
  private readonly window = inject(DOCUMENT).defaultView;
  private readonly router = inject(Router);
  protected readonly showWelcome = signal(this.shouldShowWelcome());
  protected readonly i18n = inject(I18nService);
  private readonly width = signal(this.window?.innerWidth ?? 1024);
  private readonly collapsed = signal(false);
  private readonly expanded = signal(false);
  protected readonly compact = computed(() => this.width() <= 960 ? !this.expanded() : this.collapsed());
  protected readonly menuHidden = computed(() => this.width() <= 640 && !this.expanded());
  protected readonly drawer = computed(() => this.width() <= 640 && this.expanded());

  protected resize(): void {
    const width = this.window?.innerWidth ?? 1024;
    if ((this.width() <= 640) !== (width <= 640) || width > 960) this.expanded.set(false);
    this.width.set(width);
  }

  protected toggleMenu(): void {
    const toggle = this.width() <= 960 ? this.expanded : this.collapsed;
    toggle.update((value) => !value);
  }

  protected closeMenu(): void {
    if (!this.drawer()) return;
    this.expanded.set(false);
    this.window?.document.querySelector<HTMLButtonElement>('[aria-controls="sidebar"]')?.focus();
  }
  protected readonly primary: MenuItem[] = [
    { id: 'home', key: 'shell.home', icon: 'home' },
    { id: 'library', key: 'nav.library', icon: 'gamepad' },
    { id: 'compatibility', key: 'nav.compatibility', label: 'home.compatibility', icon: 'check-shield' },
    { id: 'projects', key: 'nav.projects', icon: 'folder' },
    { id: 'editor', key: 'nav.editor', icon: 'edit' },
    { id: 'glossary', key: 'nav.glossary', icon: 'book' },
    { id: 'export', key: 'nav.export', icon: 'download' },
  ];
  protected readonly settings: MenuItem[] = [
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
    if (this.drawer()) this.expanded.set(false);
    requestAnimationFrame(() => this.focusMain(main));
  }

  protected focusMain(main: HTMLElement): void {
    const heading = main.querySelector<HTMLElement>('h1') ?? main;
    heading.focus({ preventScroll: true });
    if (this.window) this.window.document.documentElement.scrollTop = 0;
  }

  constructor() {
    // Instancia cedo para o stream de logs capturar eventos antes da tela de Logs abrir.
    inject(Workbench);
  }

  protected onLang(event: Event): void {
    this.i18n.setLang((event.target as HTMLSelectElement).value as Lang);
  }
}

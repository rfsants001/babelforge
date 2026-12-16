import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { App, WELCOME_SEEN_KEY } from './app';
import { vi } from 'vitest';
import { routes } from './app.routes';
import { CoreService } from './core/core.service';
import { MockCoreService } from './core/mock-core.service';

describe('App shell', () => {
  beforeEach(async () => {
    localStorage.setItem(WELCOME_SEEN_KEY, '1');
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter(routes, withComponentInputBinding()), { provide: CoreService, useClass: MockCoreService }],
    }).compileComponents();
  });

  afterEach(() => {
    localStorage.removeItem(WELCOME_SEEN_KEY);
    vi.restoreAllMocks();
  });

  it('offers three introductory slides and goes to Home when completed', async () => {
    localStorage.removeItem(WELCOME_SEEN_KEY);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const button = (text: string) => [...host.querySelectorAll('button')].find(el => el.textContent?.trim().startsWith(text))!;
    expect(host.querySelector('main h1')?.textContent).toContain('Seu próximo jogo');
    expect(button('Pular introdução')).toBeDefined();
    button('Continuar').click();
    await fixture.whenStable();
    expect(host.querySelector('main h1')?.textContent).toContain('A mesma cena');
    const comparison = host.querySelector('.stage')!;
    expect(comparison.classList.contains('backwards')).toBe(false);
    expect(document.activeElement).toBe(host.querySelector('#welcome-title'));
    const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    slider.value = '80';
    slider.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(slider.getAttribute('aria-valuetext')).toBe('80% original, 20% traduzido');
    expect(button('Pular introdução')).toBeDefined();
    button('Voltar').click();
    await fixture.whenStable();
    expect(host.querySelector('main h1')?.textContent).toContain('Seu próximo jogo');
    expect(comparison.isConnected).toBe(false);
    expect(host.querySelector('.stage.backwards')).not.toBeNull();
    expect(document.activeElement).toBe(host.querySelector('#welcome-title'));
    host.querySelector<HTMLButtonElement>('button[aria-label^="Slide 3 de 3"]')!.click();
    await fixture.whenStable();
    expect(host.querySelectorAll('.workflow li').length).toBe(3);
    button('Ir para o Início').click();
    await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/home');
    expect(host.querySelector('bf-home-intro')).not.toBeNull();
    expect(localStorage.getItem(WELCOME_SEEN_KEY)).toBe('1');
  });

  it('skips directly to Home and remembers the choice on the next launch', async () => {
    localStorage.removeItem(WELCOME_SEEN_KEY);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    fixture.nativeElement.querySelector('bf-welcome .skip-intro').click();
    await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/home');
    expect(fixture.nativeElement.querySelector('bf-home-intro')).not.toBeNull();
    fixture.destroy();

    const returning = TestBed.createComponent(App);
    await returning.whenStable();
    expect(returning.nativeElement.querySelector('bf-welcome')).toBeNull();
    expect(returning.nativeElement.querySelector('bf-home-intro')).not.toBeNull();
  });

  it('shows the main menu and skip link', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const links = (fixture.nativeElement as HTMLElement).querySelectorAll('nav a');
    expect(links.length).toBe(9);
    expect(links[0]?.textContent).toContain('Início');
    expect(fixture.nativeElement.querySelector('a[href="#main"]')).not.toBeNull();
  });

  it('shows the English home and keeps sidebar links accessible when collapsed', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await TestBed.inject(Router).navigateByUrl('/home');
    await fixture.whenStable();

    const host = fixture.nativeElement as HTMLElement;
    const select = host.querySelector('select') as HTMLSelectElement;
    select.value = 'en';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    expect(host.querySelector('main h1')?.textContent).toContain('Your games.');
    expect(host.querySelector('bf-home-intro button')?.textContent).toContain('Add game folder');
    const links = [...host.querySelectorAll('nav a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/home', '/library', '/compatibility', '/projects', '/editor', '/glossary', '/export', '/providers', '/logs',
    ]);
    const toggle = host.querySelector<HTMLButtonElement>('[aria-controls="sidebar"]')!;
    toggle.click();
    await fixture.whenStable();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(links[1]?.getAttribute('aria-label')).toBe('Library');
  });

  it('closes the narrow menu on Escape and restores the desktop layout after resize', async () => {
    const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1280);
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const toggle = root.querySelector<HTMLButtonElement>('[aria-controls="sidebar"]')!;
    const resize = async (size: number) => {
      width.mockReturnValue(size);
      window.dispatchEvent(new Event('resize'));
      await fixture.whenStable();
    };
    const sidebar = root.querySelector<HTMLElement>('#sidebar')!;
    await resize(480);
    expect(sidebar.inert).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    await fixture.whenStable();
    expect(sidebar.inert).toBe(false);
    expect(root.querySelector('main')!.inert).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await fixture.whenStable();
    expect(sidebar.inert).toBe(true);
    expect(root.querySelector('main')!.inert).toBe(false);
    expect(document.activeElement).toBe(toggle);
    await resize(1280);
    expect(sidebar.inert).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('switches the UI language', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const select = el.querySelector('select') as HTMLSelectElement;
    select.value = 'en';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(el.ownerDocument.documentElement.lang).toBe('en');
    expect(el.textContent).toContain('Library');
  });
});

import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';
import { CoreService } from './core/core.service';
import { MockCoreService } from './core/mock-core.service';

describe('App shell', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter(routes, withComponentInputBinding()), { provide: CoreService, useClass: MockCoreService }],
    }).compileComponents();
  });

  it('shows the main menu and skip link', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const links = (fixture.nativeElement as HTMLElement).querySelectorAll('nav a');
    expect(links.length).toBe(8);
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
      '/home', '/library', '/compatibility', '/projects', '/editor', '/export', '/providers', '/logs',
    ]);
    const toggle = host.querySelector<HTMLButtonElement>('[aria-controls="sidebar"]')!;
    toggle.click();
    await fixture.whenStable();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(links[1]?.getAttribute('aria-label')).toBe('Library');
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

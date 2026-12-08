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
    expect(links.length).toBe(4);
    expect(links[0]?.textContent).toContain('Início');
    expect(fixture.nativeElement.querySelector('a[href="#main"]')).not.toBeNull();
  });

  it('shows the English home and the five workflow links', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await TestBed.inject(Router).navigateByUrl('/home');
    await fixture.whenStable();

    const host = fixture.nativeElement as HTMLElement;
    const select = host.querySelector('select') as HTMLSelectElement;
    select.value = 'en';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    expect(host.querySelector('main h1')?.textContent).toBe('Translate your game.');
    expect(host.querySelector('bf-home-intro button')?.textContent).toContain('Add game folder');
    const workflow = Array.from(host.querySelectorAll<HTMLAnchorElement>('bf-workflow-cards a'));
    expect(workflow.map((link) => link.getAttribute('href'))).toEqual([
      '/library', '/compatibility', '/projects', '/editor', '/export',
    ]);
    expect(host.querySelector('bf-translation-preview [lang="pt-BR"]')?.textContent).toContain('A ponte');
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

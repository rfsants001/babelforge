import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';
import { CoreService } from './core/core.service';
import { MockCoreService } from './core/mock-core.service';
import { SCREENS } from './screens';

describe('App shell', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter(routes), { provide: CoreService, useClass: MockCoreService }],
    }).compileComponents();
  });

  it('renders one nav link per PRD screen', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const links = (fixture.nativeElement as HTMLElement).querySelectorAll('nav a');
    expect(links.length).toBe(SCREENS.length);
    expect(links[0]?.textContent).toContain('Dashboard');
  });

  it('switches the UI language', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const select = el.querySelector('select') as HTMLSelectElement;
    select.value = 'en';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(el.querySelector('nav a:nth-of-type(1)')?.textContent).toContain('Dashboard');
    expect(el.textContent).toContain('Library');
  });
});

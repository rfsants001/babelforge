import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding, withHashLocation } from '@angular/router';
import { routes } from './app.routes';
import { BfCoreService } from './core/bf-core.service';
import { CoreService } from './core/core.service';

export const appConfig: ApplicationConfig = {
  // Hash routing: o renderer é servido por protocolo próprio, sem fallback de servidor.
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withHashLocation(), withComponentInputBinding()),
    { provide: CoreService, useClass: BfCoreService },
  ],
};

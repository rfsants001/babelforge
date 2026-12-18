import { Type } from '@angular/core';
import { Routes } from '@angular/router';
import { Placeholder } from './placeholder';
import { SCREENS, type ScreenId } from './screens';
import { Library } from './screens/library';
import { Logs } from './screens/logs';

/** Telas do MVP (T-035a). As demais seguem como placeholder. */
export const IMPLEMENTED: Partial<Record<ScreenId, Type<unknown>>> = {
  library: Library,
  logs: Logs,
};

const loadProject = () => import('./screens/project').then(({ Project }) => Project);
const LAZY: Partial<Record<ScreenId, NonNullable<Routes[number]['loadComponent']>>> = {
  projects: loadProject,
  progress: loadProject,
  export: () => import('./screens/export').then(({ Export }) => Export),
  providers: () => import('./screens/providers').then(({ Providers }) => Providers),
  compatibility: () => import('./screens/compatibility').then(({ Compatibility }) => Compatibility),
  editor: () => import('./screens/editor').then(({ Editor }) => Editor),
  glossary: () => import('./screens/glossary').then(({ Glossary }) => Glossary),
};

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'home' },
  { path: 'home', component: Library, data: { home: true } },
  ...SCREENS.map((screen) => {
    const loadComponent = LAZY[screen];
    return { path: screen, data: { screen }, ...(loadComponent ? { loadComponent } : { component: IMPLEMENTED[screen] ?? Placeholder }) };
  }),
  { path: 'retro', pathMatch: 'full', redirectTo: 'library/retro' },
  { path: 'library/retro', loadComponent: () => import('./screens/retro').then(({ Retro }) => Retro) },
  { path: '**', redirectTo: 'home' },
];

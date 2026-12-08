import { Type } from '@angular/core';
import { Routes } from '@angular/router';
import { Placeholder } from './placeholder';
import { SCREENS, type ScreenId } from './screens';
import { Compatibility } from './screens/compatibility';
import { Glossary } from './screens/glossary';
import { Editor } from './screens/editor';
import { Export } from './screens/export';
import { Library } from './screens/library';
import { Logs } from './screens/logs';
import { Providers } from './screens/providers';
import { Project } from './screens/project';

/** Telas do MVP (T-035a). As demais seguem como placeholder. */
export const IMPLEMENTED: Partial<Record<ScreenId, Type<unknown>>> = {
  library: Library,
  compatibility: Compatibility,
  projects: Project,
  progress: Project,
  editor: Editor,
  glossary: Glossary,
  export: Export,
  logs: Logs,
  providers: Providers,
};

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'home' },
  { path: 'home', component: Library, data: { home: true } },
  ...SCREENS.map((screen) => ({ path: screen, component: IMPLEMENTED[screen] ?? Placeholder, data: { screen } })),
  { path: '**', redirectTo: 'home' },
];

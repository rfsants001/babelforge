import { Routes } from '@angular/router';
import { Placeholder } from './placeholder';
import { SCREENS } from './screens';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
  ...SCREENS.map((screen) => ({ path: screen, component: Placeholder, data: { screen } })),
  { path: '**', redirectTo: 'dashboard' },
];

import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { I18nService } from '../i18n.service';

const STEPS = [
  { route: 'library', key: 'library', icon: 'M2 4h6l2 2h8v10H2z M2 8h16' },
  { route: 'compatibility', key: 'compatibility', icon: 'M10 2l6 3v5c0 3-3 6-6 8-3-2-6-5-6-8V5z M7 10l2 2 4-4' },
  { route: 'projects', key: 'translation', icon: 'M2 4h9v8H6l-3 3v-3H2z M12 8h6v8h-2v3l-3-3h-3v-3' },
  { route: 'editor', key: 'review', icon: 'M4 12l9-9 4 4-9 9-4 1z M11 5l4 4' },
  { route: 'export', key: 'installer', icon: 'M3 6l7-4 7 4v8l-7 4-7-4z M3 6l7 4 7-4 M10 10v8' },
] as const;

@Component({
  selector: 'bf-workflow-cards',
  imports: [RouterLink],
  templateUrl: './workflow-cards.html',
  styleUrl: './workflow-cards.css',
})
export class WorkflowCards {
  protected readonly i18n = inject(I18nService);
  protected readonly steps = STEPS;
  readonly hasGames = input.required<boolean>();
}

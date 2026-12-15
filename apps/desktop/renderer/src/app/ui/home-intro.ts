import { Component, inject, input, output } from '@angular/core';
import { I18nService } from '../i18n.service';
import { jobPercent } from './job-percent';
import { RouterLink } from '@angular/router';
import { Workbench } from '../core/workbench.service';

@Component({
  selector: 'bf-home-intro',
  imports: [RouterLink],
  templateUrl: './home-intro.html',
  styleUrl: './home-intro.css',
})
export class HomeIntro {
  protected readonly jobPercent = jobPercent;
  protected readonly wb = inject(Workbench);
  protected readonly i18n = inject(I18nService);
  readonly adding = input.required<boolean>();
  readonly busy = input.required<boolean>();
  readonly addFolder = output<HTMLButtonElement>();
}

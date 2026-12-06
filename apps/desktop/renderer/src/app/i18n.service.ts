import { Injectable, signal } from '@angular/core';
import { SCREENS } from './screens';

export type Lang = 'pt-BR' | 'en';

const NAV_PT: Record<(typeof SCREENS)[number], string> = {
  dashboard: 'Dashboard',
  library: 'Biblioteca',
  compatibility: 'Relatório de compatibilidade',
  providers: 'Providers de IA',
  projects: 'Projetos',
  editor: 'Editor',
  glossary: 'Glossário',
  progress: 'Progresso',
  logs: 'Logs',
  patches: 'Patches',
  export: 'Exportar instalador',
  adapters: 'Adapters',
  settings: 'Configurações',
};

const NAV_EN: Record<(typeof SCREENS)[number], string> = {
  dashboard: 'Dashboard',
  library: 'Library',
  compatibility: 'Compatibility report',
  providers: 'AI providers',
  projects: 'Projects',
  editor: 'Editor',
  glossary: 'Glossary',
  progress: 'Progress',
  logs: 'Logs',
  patches: 'Patches',
  export: 'Export installer',
  adapters: 'Adapters',
  settings: 'Settings',
};

const prefix = (p: string, d: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(d).map(([k, v]) => [`${p}.${k}`, v]));

export const DICTIONARY: Record<Lang, Record<string, string>> = {
  'pt-BR': { ...prefix('nav', NAV_PT), 'common.soon': 'em breve', 'app.name': 'Babelforge', 'common.language': 'Idioma' },
  en: { ...prefix('nav', NAV_EN), 'common.soon': 'coming soon', 'app.name': 'Babelforge', 'common.language': 'Language' },
};

/** Dicionário simples PT-BR/EN. Chave ausente devolve a própria chave (visível, nunca quebra). */
@Injectable({ providedIn: 'root' })
export class I18nService {
  readonly lang = signal<Lang>('pt-BR');

  t(key: string): string {
    return DICTIONARY[this.lang()][key] ?? key;
  }

  setLang(lang: Lang): void {
    this.lang.set(lang);
  }
}

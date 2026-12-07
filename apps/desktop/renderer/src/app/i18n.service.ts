import { Injectable, signal } from '@angular/core';
import { SCREEN_EN, SCREEN_PT } from './i18n-strings';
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
  'pt-BR': { ...prefix('nav', NAV_PT), ...SCREEN_PT, 'common.soon': 'em breve', 'app.name': 'Babelforge', 'common.language': 'Idioma' },
  en: { ...prefix('nav', NAV_EN), ...SCREEN_EN, 'common.soon': 'coming soon', 'app.name': 'Babelforge', 'common.language': 'Language' },
};

/** Dicionário simples PT-BR/EN. Chave ausente devolve a própria chave (visível, nunca quebra). */
@Injectable({ providedIn: 'root' })
export class I18nService {
  readonly lang = signal<Lang>('pt-BR');

  /** Traduz `key`; `{nome}` no texto é trocado por `params.nome`. */
  t(key: string, params?: Record<string, string | number>): string {
    const text = DICTIONARY[this.lang()][key] ?? key;
    return params ? text.replace(/\{(\w+)\}/g, (m, k: string) => String(params[k] ?? m)) : text;
  }

  setLang(lang: Lang): void {
    this.lang.set(lang);
  }
}

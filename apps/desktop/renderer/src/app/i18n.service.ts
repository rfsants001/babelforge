import { DOCUMENT, Injectable, inject, signal } from '@angular/core';
import { AI_EN, AI_PT } from './ai-strings';
import { SCREEN_EN, SCREEN_PT } from './i18n-strings';
import { PROJECT_FEATURES_EN, PROJECT_FEATURES_PT } from './feature-strings';
import { WELCOME_EN, WELCOME_PT } from './ui/welcome/welcome-strings';
import { SCREENS } from './screens';

export type Lang = 'pt-BR' | 'en';

const NAV_PT: Record<(typeof SCREENS)[number], string> = {
  dashboard: 'Dashboard',
  library: 'Biblioteca',
  compatibility: 'Relatório de compatibilidade',
  providers: 'IA de tradução',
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
  providers: 'Translation AI',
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
  'pt-BR': { ...prefix('nav', NAV_PT), ...SCREEN_PT, ...PROJECT_FEATURES_PT, ...AI_PT, ...WELCOME_PT, 'common.soon': 'em breve', 'app.name': 'Babelforge', 'common.language': 'Idioma', 'shell.skip': 'Ir para o conteúdo', 'shell.workflow': 'Etapas da tradução', 'flow.review': 'Revisar tradução', 'flow.compatReady': 'Você pode criar um projeto', 'flow.compatNext': 'Confira o nível de suporte abaixo. O projeto prepara uma cópia de trabalho para a tradução.', 'flow.outputHint': 'Escolhida ao gerar o instalador' },
  en: { ...prefix('nav', NAV_EN), ...SCREEN_EN, ...PROJECT_FEATURES_EN, ...AI_EN, ...WELCOME_EN, 'common.soon': 'coming soon', 'app.name': 'Babelforge', 'common.language': 'Language', 'shell.skip': 'Skip to content', 'shell.workflow': 'Translation steps', 'flow.review': 'Review translation', 'flow.compatReady': 'You can create a project', 'flow.compatNext': 'Check the support level below. The project prepares a working copy for translation.', 'flow.outputHint': 'Selected when you build the installer' },
};

/** Dicionário simples PT-BR/EN. Chave ausente devolve a própria chave (visível, nunca quebra). */
@Injectable({ providedIn: 'root' })
export class I18nService {
  private readonly document = inject(DOCUMENT);
  readonly lang = signal<Lang>('pt-BR');

  /** Traduz `key`; `{nome}` no texto é trocado por `params.nome`. */
  t(key: string, params?: Record<string, string | number>): string {
    const text = DICTIONARY[this.lang()][key] ?? key;
    return params ? text.replace(/\{(\w+)\}/g, (m, k: string) => String(params[k] ?? m)) : text;
  }

  number(value: number): string {
    return value.toLocaleString(this.lang());
  }

  setLang(lang: Lang): void {
    this.lang.set(lang);
    this.document.documentElement.lang = lang;
  }
}

/** Telas do PRD §8, na ordem da navegação lateral. `id` é a rota e a chave i18n (`nav.<id>`). */
export const SCREENS = [
  'dashboard',
  'library',
  'compatibility',
  'providers',
  'projects',
  'editor',
  'glossary',
  'progress',
  'logs',
  'patches',
  'export',
  'adapters',
  'settings',
] as const;

export type ScreenId = (typeof SCREENS)[number];

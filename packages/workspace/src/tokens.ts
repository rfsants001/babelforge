import type { TokenProfile } from '@babelforge/contracts';

/** Uma regra de token protegido. `emit:false` consome o trecho sem gerar token (ex.: `%%`). */
export interface TokenRule {
  readonly name: string;
  readonly pattern: RegExp;
  readonly emit?: boolean;
}

export interface TokenProfileDef {
  readonly name: string;
  readonly rules: readonly TokenRule[];
}

const DEFAULT_RULES: readonly TokenRule[] = [
  { name: 'line-break', pattern: /\r\n|\r|\n/g },
  { name: 'escape', pattern: /\\[ntr]/g },
  { name: 'template-literal', pattern: /\$\{[^{}\r\n]*\}/g },
  { name: 'mustache', pattern: /\{\{[^{}\r\n]*\}\}/g },
  { name: 'brace', pattern: /\{[^{}\r\n]*\}/g },
  // `%%` é literal (não é token), mas é consumido para `%%s` não virar `%s`.
  { name: 'percent-literal', pattern: /%%/g, emit: false },
  // The space flag must end at a word boundary so prose like "12% said" is not a placeholder.
  { name: 'printf', pattern: /%(?:\d+\$)?(?:[-+0#]*\d*(?:\.\d+)?[sdif]|[-+ 0#]*\d*(?:\.\d+)?[sdif](?![\p{L}\p{N}_]))/gu },
  { name: 'html-tag', pattern: /<\/?[a-zA-Z][^<>\r\n]*>/g },
  { name: 'bbcode', pattern: /\[\/?[a-zA-Z][a-zA-Z0-9]*(?:=[^\]\r\n]*)?\]/g },
];

const registry = new Map<string, TokenProfileDef>();

/** Registra (ou substitui) um perfil. Perfis por engine somam regras ao `default`. */
export function registerTokenProfile(def: TokenProfileDef): void {
  registry.set(def.name, def);
}

registerTokenProfile({ name: 'default', rules: DEFAULT_RULES });
registerTokenProfile({
  name: 'unreal',
  rules: [
    { name: 'unreal-escape', pattern: /\\[nrtNRT"\\]/g },
    { name: 'unreal-macro', pattern: /%[A-Za-z_]\w*%?|%\d+(?![\d$A-Za-z])|\$\([^()\r\n]+\)|\|[A-Za-z_]\w*\|/g },
    ...DEFAULT_RULES,
  ],
});
registerTokenProfile({
  name: 'rpgmaker',
  rules: [
    { name: 'rpg-code', pattern: /\\(?:[A-Za-z]+\[[^\]\r\n]*\]|[A-Za-z]+|[\\$.|!><^{}])/g },
    { name: 'rpg-position', pattern: /%\d+(?![\d$a-zA-Z])/g },
    ...DEFAULT_RULES,
  ],
});

registerTokenProfile({
  name: 'renpy',
  rules: [
    { name: 'renpy-interpolation', pattern: /\[(?:[^[\]\r\n]|\[[^[\]\r\n]*\])+\]/g },
    { name: 'renpy-literal-bracket', pattern: /\[\[|\{\{/g },
    ...DEFAULT_RULES,
  ],
});

/** Perfil desconhecido/ainda sem regras próprias cai no `default`. */
export function getTokenProfile(name: TokenProfile | string = 'default'): TokenProfileDef {
  return registry.get(name) ?? (registry.get('default') as TokenProfileDef);
}

interface Hit {
  start: number;
  end: number;
  text: string;
  emit: boolean;
}

/**
 * Extrai os tokens protegidos na ordem de ocorrência. Sem sobreposição: em cada
 * posição vence o match mais longo (`{{x}}` não vira também `{x}`).
 */
export function protectedTokenRanges(text: string, profile: TokenProfile | string = 'default'): Hit[] {
  const hits: Hit[] = [];
  for (const rule of getTokenProfile(profile).rules) {
    const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
    for (const m of text.matchAll(new RegExp(rule.pattern.source, flags))) {
      if (m[0].length === 0) continue;
      hits.push({ start: m.index, end: m.index + m[0].length, text: m[0], emit: rule.emit !== false });
    }
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Hit[] = [];
  let cursor = 0;
  for (const h of hits) {
    if (h.start < cursor) continue;
    cursor = h.end;
    if (h.emit) out.push(h);
  }
  return out;
}

export function extractProtectedTokens(text: string, profile: TokenProfile | string = 'default'): string[] {
  return protectedTokenRanges(text, profile).map((token) => token.text);
}

export interface TokenComparison {
  ok: boolean;
  missing: string[];
  extra: string[];
}

function counts(list: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of list) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
}

/** Compara como multiconjunto (a ordem pode mudar). `missing` = na fonte e não no alvo. */
export function compareProtectedTokens(
  source: string,
  target: string,
  profile: TokenProfile | string = 'default',
): TokenComparison {
  const src = counts(extractProtectedTokens(source, profile));
  const tgt = counts(extractProtectedTokens(target, profile));
  const missing: string[] = [];
  const extra: string[] = [];
  for (const [t, n] of src) for (let i = tgt.get(t) ?? 0; i < n; i++) missing.push(t);
  for (const [t, n] of tgt) for (let i = src.get(t) ?? 0; i < n; i++) extra.push(t);
  return { ok: missing.length === 0 && extra.length === 0, missing, extra };
}

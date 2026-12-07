import type { ValidationIssue } from '@babelforge/contracts';
import type { EditorSegment } from './core.service';

/** Tokens que a tradução não pode alterar (variáveis, códigos de engine, tags, printf). */
const TOKEN_RE = /\{[^{}]+\}|\\[A-Za-z]\[\d+\]|<\/?[a-z][^<>]*>|%\d*[sd]/g;

export function protectedTokens(text: string): string[] {
  return text.match(TOKEN_RE) ?? [];
}

export interface TextPart {
  text: string;
  token: boolean;
}

/** Divide o texto em trechos normais e tokens protegidos, para realce. */
export function splitTokens(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    const at = m.index ?? 0;
    if (at > last) parts.push({ text: text.slice(last, at), token: false });
    parts.push({ text: m[0], token: true });
    last = at + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), token: false });
  return parts;
}

export type LocalIssue = Pick<ValidationIssue, 'rule' | 'severity'>;

/** Validação local (mock) do alvo; o motor real vem do core. */
export function checkTarget(source: string, target: string): LocalIssue[] {
  if (target.trim() === '') return [];
  const issues: LocalIssue[] = [];
  const have = [...protectedTokens(target)];
  const missing = protectedTokens(source).some((t) => {
    const i = have.indexOf(t);
    if (i < 0) return true;
    have.splice(i, 1);
    return false;
  });
  if (missing) issues.push({ rule: 'protected-tokens', severity: 'error' });
  if (target === source) issues.push({ rule: 'untranslated-copy', severity: 'warning' });
  if (target !== target.trim()) issues.push({ rule: 'whitespace', severity: 'warning' });
  return issues;
}

const LINES = [
  'Welcome back, {player}.',
  'You found \\C[2]Iron Key\\C[0] x%d.',
  'The gate is <b>locked</b>. Find another way.',
  'Mira: "We should not be here."',
  'Press {action} to open the map.',
  'The forge is cold, but the embers remember.',
  'Take this. It belongs to \\N[1] now.',
  'You have %d gold. The smith wants %d.',
  'Save the game? <i>Progress will be overwritten.</i>',
  'Something moves in the dark.',
];
const SPEAKERS = ['Mira', 'Smith', 'Narrator', 'Guard', undefined];
const FILES = ['data/dialogue_01.json', 'data/dialogue_02.json', 'data/items.json', 'data/ui.json'];

/** Texto "traduzido" falso; preserva os tokens. */
export function fakeTranslate(source: string): string {
  return `[pt] ${source}`;
}

/** Gera segmentos determinísticos para a grade (o canal real de segmentos chega com o core). */
export function generateSegments(count: number): EditorSegment[] {
  return Array.from({ length: count }, (_, i): EditorSegment => {
    const speaker = SPEAKERS[i % SPEAKERS.length];
    return {
      id: `seg-${i + 1}`,
      source: `${LINES[i % LINES.length]}${i >= LINES.length ? ` (${Math.floor(i / LINES.length) + 1})` : ''}`,
      target: '',
      status: i % 61 === 0 ? 'blocked' : 'untranslated',
      file: FILES[i % FILES.length] ?? 'data/dialogue_01.json',
      ...(speaker ? { speaker } : {}),
    };
  });
}

/** Aplica o resultado da tradução até `upTo` (índice exclusivo), de forma determinística. */
export function applyTranslation(segments: EditorSegment[], upTo: number): EditorSegment[] {
  return segments.map((s, i) => {
    if (i >= upTo || s.status !== 'untranslated') return s;
    // Cada 43º perde um token de propósito: exemplo real de issue no editor.
    const text = fakeTranslate(s.source);
    const target = i % 43 === 7 ? text.replace(/\{[^{}]+\}|%d/, '') : text;
    return { ...s, target, status: i % 7 === 0 ? 'draft' : 'translated' };
  });
}

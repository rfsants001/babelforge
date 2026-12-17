import { z } from 'zod';
import { EvidenceSchema } from './base.js';
import type { GameInstall } from './game.js';

export const EngineKindSchema = z.enum([
  'unity-mono', 'unity-il2cpp', 'unreal-2', 'unreal-3', 'unreal-4', 'unreal-5', 'godot',
  'rpgmaker-mv', 'rpgmaker-mz', 'renpy', 'creation', 're-engine',
  'gamemaker', 'fixture-json', 'unknown',
]);
export type EngineKind = z.infer<typeof EngineKindSchema>;

export const EngineDetectionSchema = z.object({
  engine: EngineKindSchema,
  version: z.string().optional(),
  confidence: z.number().min(0).max(1),
  evidences: z.array(EvidenceSchema),
});
export type EngineDetection = z.infer<typeof EngineDetectionSchema>;

export interface EngineDetector {
  readonly engine: EngineKind;
  detect(game: GameInstall): Promise<EngineDetection | null>;
}

export const ProtectionReportSchema = z.object({
  encrypted: z.array(EvidenceSchema),
  anticheat: z.array(EvidenceSchema),
  signed: z.array(EvidenceSchema),
  verdict: z.enum(['clear', 'warn', 'blocked']),
});
export type ProtectionReport = z.infer<typeof ProtectionReportSchema>;

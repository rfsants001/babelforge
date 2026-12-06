import { describe, expect, it } from 'vitest';
import {
  AdapterManifestSchema, ApplyResultSchema, BfErrorSchema, BuildResultSchema, CharacterSchema,
  CompatibilityReportSchema, EngineDetectionSchema, EvidenceSchema, ExtractedSegmentSchema, GameInstallSchema,
  GlossaryEntrySchema, IpcChannels, LocateStrategySchema, PatchManifestSchema, PatchOperationSchema,
  PipelineEventSchema, ProjectManifestSchema, ProtectionReportSchema, ReviewRequestSchema, ReviewResponseSchema,
  SegmentSchema, Sha256Schema, TranslationRequestSchema, TranslationResponseSchema, ValidationIssueSchema,
  VerifyResultSchema, ProviderInfoSchema, CONTRACTS_VERSION,
} from '../src/index.js';

const H = 'a'.repeat(64);
const H2 = 'b'.repeat(64);
const ULID = '01HZX3K9Q7M2V8N4P5R6S7T8WX';
const NOW = '2026-12-06T10:00:00Z';

const evidence = { kind: 'file', path: 'data/x.json', weight: 0.5 };
const engine = { engine: 'fixture-json', confidence: 0.9, evidences: [evidence] };
const protection = { encrypted: [], anticheat: [], signed: [], verdict: 'clear' };
const context = { file: 'data/text/dialogue.json', key: 'a/1' };
const segment = {
  id: 'dialogue:scene1/3', source: 'Hello {player}', context, tokenProfile: 'default',
  sourceHash: H, protectedTokens: ['{player}'], target: '', status: 'untranslated',
};
const project = {
  schemaVersion: 1, id: ULID, name: 'Fixture PT-BR', gameId: 'manual:abc', gameTitle: 'FixtureGame',
  adapterId: 'fixture-json', adapterVersion: '0.1.0',
  languages: { source: 'en', target: 'pt-BR' },
  baseline: { files: { 'data/text/dialogue.json': H } },
  translation: { providerChain: ['ollama'] },
  credits: { authors: ['rafa'] },
  createdAt: NOW, updatedAt: NOW,
};
const op = { op: 'diff', path: 'data/text/dialogue.json', sourceHash: H, targetHash: H2, payload: 'payload/0001.diff' };
const patch = {
  schemaVersion: 1, patchId: ULID, name: 'Traducao PT-BR', version: '1.0.0',
  game: {
    title: 'FixtureGame', stores: [{ store: 'steam', appId: '1' }],
    compatibleBuilds: [{ anchorFile: 'FixtureGame.exe', anchorHash: H }],
    locate: [{ kind: 'steam-library', appId: '1' }],
  },
  language: { source: 'en', target: 'pt-BR' }, authors: ['rafa'], translationLicense: 'CC-BY-4.0',
  generator: { name: 'babelforge', version: '0.1.0', adapterId: 'fixture-json', adapterVersion: '0.1.0' },
  operations: [op], createdAt: NOW, disclaimer: 'Game and trademarks belong to their owners.',
};
const treq = {
  batchId: 'b1', sourceLang: 'en', targetLang: 'pt-BR',
  segments: [{ id: 's1', source: 'Hi', context, protectedTokens: [] }], glossary: [], characters: [],
};

type Case = { name: string; schema: { safeParse(v: unknown): { success: boolean } }; valid: unknown; invalid: unknown };
const cases: Case[] = [
  { name: 'Sha256', schema: Sha256Schema, valid: H, invalid: 'ABC' },
  { name: 'Evidence', schema: EvidenceSchema, valid: evidence, invalid: { ...evidence, weight: 2 } },
  { name: 'BfError', schema: BfErrorSchema, valid: { code: 'CANCELLED', message: 'x' }, invalid: { code: 'NOPE', message: 'x' } },
  {
    name: 'GameInstall', schema: GameInstallSchema,
    valid: { id: 'steam:1', store: 'steam', title: 'G', installDir: '/g', executables: ['g.exe'], detectedAt: NOW },
    invalid: { id: 'bogus', store: 'steam', title: 'G', installDir: '/g', executables: [], detectedAt: NOW },
  },
  { name: 'EngineDetection', schema: EngineDetectionSchema, valid: engine, invalid: { ...engine, engine: 'quake' } },
  { name: 'ProtectionReport', schema: ProtectionReportSchema, valid: protection, invalid: { ...protection, verdict: 'maybe' } },
  {
    name: 'AdapterManifest', schema: AdapterManifestSchema,
    valid: {
      id: 'fixture-json', name: 'Fixture', version: '0.1.0', engines: ['fixture-json'], stability: 'experimental',
      level: 'L2', formats: ['json'], patchStrategies: ['overlay-new-files'], license: 'MIT',
    },
    invalid: {
      id: 'fixture-json', name: 'Fixture', version: 'x', engines: [], stability: 'experimental',
      level: 'L9', formats: [], patchStrategies: [], license: 'MIT',
    },
  },
  {
    name: 'CompatibilityReport', schema: CompatibilityReportSchema,
    valid: { gameId: 'manual:abc', adapterId: null, engine, protection, level: null, strategy: null, blockers: [], warnings: [] },
    invalid: { gameId: 'manual:abc', adapterId: null, engine, protection, level: 'L7', strategy: null, blockers: [], warnings: [] },
  },
  { name: 'ApplyResult', schema: ApplyResultSchema, valid: { appliedFiles: [], appliedSegments: 1, skippedSegments: 0 }, invalid: { appliedFiles: [] } },
  { name: 'BuildResult', schema: BuildResultSchema, valid: { outputs: [], strategy: 'binary-diff' }, invalid: { outputs: [], strategy: 'zip' } },
  { name: 'VerifyResult', schema: VerifyResultSchema, valid: { ok: true, checkedSegments: 0, issues: [] }, invalid: { ok: 'yes' } },
  { name: 'ExtractedSegment', schema: ExtractedSegmentSchema, valid: { id: 'a:1', source: 'x', context, tokenProfile: 'renpy' }, invalid: { id: '', source: 'x', context, tokenProfile: 'renpy' } },
  { name: 'Segment', schema: SegmentSchema, valid: segment, invalid: { ...segment, sourceHash: 'nothex' } },
  { name: 'ProjectManifest', schema: ProjectManifestSchema, valid: project, invalid: { ...project, schemaVersion: 2 } },
  { name: 'GlossaryEntry', schema: GlossaryEntrySchema, valid: { term: 'Mana', caseSensitive: true, kind: 'name' }, invalid: { term: '', caseSensitive: true, kind: 'name' } },
  { name: 'Character', schema: CharacterSchema, valid: { id: 'c1', name: 'Ana', aliases: [] }, invalid: { id: 'c1', name: 'Ana', aliases: [], gender: 'x' } },
  { name: 'ProviderInfo', schema: ProviderInfoSchema, valid: { id: 'ollama', kind: 'api', displayName: 'Ollama', local: true }, invalid: { id: 'ollama', kind: 'web', displayName: 'Ollama', local: true } },
  { name: 'TranslationRequest', schema: TranslationRequestSchema, valid: treq, invalid: { ...treq, batchId: '' } },
  { name: 'TranslationResponse', schema: TranslationResponseSchema, valid: { batchId: 'b1', items: [{ id: 's1', target: 'Oi' }], model: 'm' }, invalid: { batchId: 'b1', items: [{ id: 's1' }], model: 'm' } },
  {
    name: 'ReviewRequest', schema: ReviewRequestSchema,
    valid: { batchId: 'b', sourceLang: 'en', targetLang: 'pt-BR', items: [{ id: 'a', source: 's', target: 't', context }], glossary: [] },
    invalid: { batchId: 'b', sourceLang: 'en', items: [], glossary: [] },
  },
  { name: 'ReviewResponse', schema: ReviewResponseSchema, valid: { batchId: 'b', items: [{ id: 'a', verdict: 'ok' }], model: 'm' }, invalid: { batchId: 'b', items: [{ id: 'a', verdict: 'meh' }], model: 'm' } },
  { name: 'ValidationIssue', schema: ValidationIssueSchema, valid: { rule: 'encoding', severity: 'error', message: 'm', segmentId: 's' }, invalid: { rule: 'nope', severity: 'error', message: 'm', segmentId: 's' } },
  { name: 'PatchOperation', schema: PatchOperationSchema, valid: op, invalid: { ...op, sourceHash: undefined } },
  { name: 'LocateStrategy', schema: LocateStrategySchema, valid: { kind: 'manual' }, invalid: { kind: 'registry', hive: 'HKXX', key: 'k', value: 'v' } },
  { name: 'PatchManifest', schema: PatchManifestSchema, valid: patch, invalid: { ...patch, operations: [{ ...op, path: '../evil' }] } },
  { name: 'PipelineEvent', schema: PipelineEventSchema, valid: { type: 'job.progress', jobId: 'j', progress: 0.5 }, invalid: { type: 'job.progress', jobId: 'j', progress: 5 } },
];

describe('data schemas', () => {
  for (const c of cases) {
    it(`${c.name}: accepts valid`, () => expect(c.schema.safeParse(c.valid).success).toBe(true));
    it(`${c.name}: rejects invalid`, () => expect(c.schema.safeParse(c.invalid).success).toBe(false));
  }
});

describe('PatchOperation path safety', () => {
  it('accepts ordinary nested paths', () => {
    for (const ok of ['data/text/dialogue.json', 'Content/Paks/Game_P.pak', 'console.json', 'nullable/x.txt']) {
      expect(PatchOperationSchema.safeParse({ ...op, path: ok }).success).toBe(true);
    }
  });
  const bad = [
    '/etc/passwd', '../x', 'a/../../x', 'a/..', 'a\\b', '..\\x', 'C:/Windows/x', 'C:\\x', 'file.txt:stream',
    'a//b', 'a/b/', 'a\0b', './x', 'a/./b', 'CON', 'data/nul.txt', 'x/COM1.json', 'lpt9', 'dir./f', 'f ', 'a/b?.txt', 'a<b',
  ];
  for (const p of bad) {
    it(`rejects path ${JSON.stringify(p)}`, () => {
      expect(PatchOperationSchema.safeParse({ ...op, path: p }).success).toBe(false);
    });
  }
  it('rejects unsafe payload path', () => {
    expect(PatchOperationSchema.safeParse({ ...op, payload: '../payload' }).success).toBe(false);
  });
  it('requires sourceHash for diff only', () => {
    expect(PatchOperationSchema.safeParse({ ...op, sourceHash: undefined }).success).toBe(false);
    expect(PatchOperationSchema.safeParse({ op: 'add', path: 'new/file.txt', targetHash: H, payload: 'payload/1' }).success).toBe(true);
  });
});

describe('ipc', () => {
  it('has coherent channels', () => {
    for (const ch of Object.values(IpcChannels)) {
      expect(ch.request).toBeDefined();
      expect(ch.response).toBeDefined();
    }
    expect(IpcChannels['job.cancel'].request.safeParse({ jobId: 'j1' }).success).toBe(true);
    expect(IpcChannels['job.cancel'].request.safeParse({}).success).toBe(false);
    expect(IpcChannels['job.start'].request.safeParse({ projectId: 'p', kind: 'rm -rf' }).success).toBe(false);
    expect(IpcChannels['installer.build'].response.safeParse({ ok: false, error: { code: 'INSTALLER_FAILED', message: 'x' } }).success).toBe(true);
  });
  it('exports contracts version', () => expect(CONTRACTS_VERSION).toBe(1));
});

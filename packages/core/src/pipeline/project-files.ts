import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  CharacterSchema,
  GameInstallSchema,
  GlossaryEntrySchema,
  ProjectManifestSchema,
  CompatibilityReportSchema,
  EngineDetectionSchema,
  type Character,
  type CompatibilityReport,
  type EngineDetection,
  type GameInstall,
  type GlossaryEntry,
  type ProjectManifest,
  type Segment,
} from '@babelforge/contracts';
import { readAllSegments, writeSegments } from '@babelforge/workspace';
import { z } from 'zod';
import { failure } from './errors.js';
import type { PipelineRequest } from './types.js';

/** On-disk layout (TECHNICAL_SPECIFICATION §6); everything under `.babelforge/` is not exported. */
export function layout(projectDir: string) {
  const meta = join(projectDir, '.babelforge');
  return {
    manifest: join(projectDir, 'babelforge.project.json'),
    glossary: join(projectDir, 'glossary.json'),
    characters: join(projectDir, 'characters.json'),
    translations: join(projectDir, 'translations'),
    meta,
    inspect: join(meta, 'inspect.json'),
    validation: join(meta, 'validation.json'),
    patchInfo: join(meta, 'patch.json'),
    installerInfo: join(meta, 'installer.json'),
    requests: join(meta, 'pipeline'),
    /** Adapter work dir (`applied/` and `build/` live inside). */
    work: join(meta, 'work'),
    build: join(meta, 'work', 'build'),
    out: join(projectDir, 'out'),
  };
}

export async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
}

export async function readJson(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw failure('WORKSPACE_MISSING', `arquivo ilegível: ${file} (${(e as Error).message})`);
  }
}

/** Reads + validates a project file; absent file -> WORKSPACE_MISSING. */
export async function readRequired<T>(file: string, schema: z.ZodType<T>, what: string): Promise<T> {
  const raw = await readJson(file);
  if (raw === undefined) {
    throw failure('WORKSPACE_MISSING', `${what} não encontrado: ${file}`, 'rode os estágios anteriores (inspect, project) primeiro');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw failure('WORKSPACE_MISSING', `${what} inválido: ${parsed.error.issues[0]?.message ?? ''}`);
  return parsed.data;
}

export const InspectFileSchema = z.object({
  projectId: z.string(),
  game: GameInstallSchema,
  detections: z.array(EngineDetectionSchema),
  adapterId: z.string(),
  report: CompatibilityReportSchema,
});
export type InspectFile = z.infer<typeof InspectFileSchema>;
export type { CompatibilityReport, EngineDetection };

export const readManifest = (projectDir: string): Promise<ProjectManifest> =>
  readRequired(layout(projectDir).manifest, ProjectManifestSchema, 'projeto');

export const readGame = async (projectDir: string): Promise<GameInstall> =>
  (await readRequired(layout(projectDir).inspect, InspectFileSchema, 'inspeção do jogo')).game;

export async function readGlossary(projectDir: string): Promise<GlossaryEntry[]> {
  const raw = await readJson(layout(projectDir).glossary);
  return raw === undefined ? [] : z.array(GlossaryEntrySchema).parse(raw);
}

export async function readCharacters(projectDir: string): Promise<Character[]> {
  const raw = await readJson(layout(projectDir).characters);
  return raw === undefined ? [] : z.array(CharacterSchema).parse(raw);
}

const fileIdOf = (segmentId: string): string => {
  const i = segmentId.indexOf(':');
  return i < 0 ? segmentId : segmentId.slice(0, i);
};

/** Safe file name for a fileId (ids are adapter-controlled, never trusted as paths). */
const fileNameFor = (fileId: string): string => `${fileId.replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`;

export async function loadSegments(projectDir: string): Promise<Segment[]> {
  const dir = layout(projectDir).translations;
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.jsonl')).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const out: Segment[] = [];
  for (const n of names) out.push(...(await readAllSegments(join(dir, n))));
  return out;
}

/** Groups by fileId (order preserved) and rewrites each `translations/<fileId>.jsonl` atomically. */
export async function saveSegments(projectDir: string, segments: readonly Segment[]): Promise<string[]> {
  const dir = layout(projectDir).translations;
  await mkdir(dir, { recursive: true });
  const groups = new Map<string, Segment[]>();
  for (const s of segments) {
    const id = fileIdOf(s.id);
    const g = groups.get(id);
    if (g) g.push(s);
    else groups.set(id, [s]);
  }
  const files: string[] = [];
  for (const [id, group] of groups) {
    const file = join(dir, fileNameFor(id));
    await writeSegments(file, group);
    files.push(file);
  }
  return files;
}

export async function saveRequest(projectDir: string, jobId: string, req: PipelineRequest): Promise<void> {
  await writeJson(join(layout(projectDir).requests, `${jobId}.json`), req);
}

export async function loadRequest(projectDir: string, jobId: string): Promise<PipelineRequest | undefined> {
  const raw = await readJson(join(layout(projectDir).requests, `${jobId}.json`));
  return raw === undefined ? undefined : (raw as PipelineRequest);
}

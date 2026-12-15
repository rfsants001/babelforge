import { assertOutsideSource, exportPs3Folder, inspectPs3Folder, ps3Boot, readPs3Text } from './retro-ps3.js';
import type { CdMode } from './retro-cd.js';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { z } from 'zod';
import {
  RetroImageSchema, RetroProfileSchema, RetroSegmentSchema, TranslationResponseSchema, UsageSchema,
  type BfError, type RetroImage, type RetroIssue, type RetroProfile, type RetroProject,
  type RetroProjectSummary, type RetroSegment, type TranslationProvider, type TranslationRequest, type Usage,
} from '@babelforge/contracts';
import { compareProtectedTokens, extractProtectedTokens } from '@babelforge/workspace';
import { checkSlots, detectMedia, hashMedia, inspectImage, readLogical, RetroError } from './retro-media.js';
import { prepareEdits, writeOutput } from './retro-patch.js';

export type RetroFileKind = 'image' | 'profile' | 'emulator';
const IMAGE_EXTENSION: Record<RetroImage['format'], string> = {
  ines: '.nes', 'snes-rom': '.sfc', 'genesis-bin': '.md', 'n64-z64': '.z64', 'n64-v64': '.v64',
  'n64-n64': '.n64', iso: '.iso', 'raw-cd': '.bin', 'ps3-folder': '', 'gb-rom': '.gb', 'gba-rom': '.gba',
};
const BATCH = 16;
// Amortize Codex startup for short strings, but avoid grouping many long dialogue lines.
const CODEX_BATCH = 40;
const CODEX_SOURCE_CHARS = 5_000;
const CODEX_PAYLOAD_BYTES = 12_000;
const MAX_PROFILE = 4 * 1024 * 1024;
const MAX_SELECTIONS = 12;
type Encoding = RetroProfile['encoding'];
type Slot = RetroProfile['slots'][number];
type Artifact = NonNullable<RetroProject['artifact']>;
type Selection = { path: string; image: RetroImage; cueMode?: CdMode };

export interface RetroWorkspaceOptions {
  dataDir: string;
  pickFile: (kind: RetroFileKind) => Promise<string | null>;
  pickFolder: (title?: string) => Promise<string | null>;
  providers: (id: string) => TranslationProvider | undefined;
  launch?: (executable: string, image: string) => Promise<void>;
}

const StoredSchema = z.object({
  image: RetroImageSchema,
  profile: RetroProfileSchema,
  sourcePath: z.string(),
  cueMode: z.union([z.literal(1), z.literal(2)]).optional(),
  targetLanguage: z.string(),
  segments: z.array(RetroSegmentSchema),
  usage: UsageSchema.optional(),
  artifact: z.object({ image: z.string(), patch: z.string(), manifest: z.string(), sha256: z.string(), cue: z.string().optional() }).optional(),
});
type Stored = z.infer<typeof StoredSchema>;

const hasControls = (text: string) => Array.from(text).some((char) => {
  const code = char.codePointAt(0)!;
  return code < 32 && code !== 9 && code !== 10 && code !== 13 || code >= 127 && code <= 159;
});
const validText = (text: string) => text.trim().length > 0 && !hasControls(text);

function extractText(bytes: Buffer, slot: Slot, encoding: Encoding): string {
  let textBytes: Buffer;
  if (slot.terminated) {
    const end = bytes.indexOf(0);
    if (end < 1 || bytes.subarray(end).some((b) => b !== 0)) throw new Error('Expected NUL and zero padding');
    textBytes = bytes.subarray(0, end);
  } else {
    let end = bytes.length;
    while (end && bytes[end - 1] === 32) end--;
    textBytes = bytes.subarray(0, end);
  }
  if (encoding === 'ascii' && textBytes.some((b) => b > 127)) throw new Error('Non-ASCII input');
  const text = encoding === 'utf8' ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(textBytes)
    : textBytes.toString('latin1');
  if (!validText(text)) throw new Error('Expected readable text');
  return text;
}

function targetIssue(segment: RetroSegment, target: string, encoding: Encoding): RetroIssue | undefined {
  if (!target.trim()) return 'missing';
  if (!validText(target)) return 'encoding';
  const codec = encoding === 'utf8' ? 'utf8' : 'latin1';
  const bytes = Buffer.from(target, codec);
  if (bytes.toString(codec) !== target || encoding === 'ascii' && bytes.some((b) => b > 127)) return 'encoding';
  if (bytes.length > segment.maxBytes) return 'capacity';
  if (!compareProtectedTokens(segment.source, target).ok) return 'tokens';
  return undefined;
}

function withTarget(segment: RetroSegment, target: string, encoding: Encoding): RetroSegment {
  const base = { ...segment };
  delete base.issue;
  const issue = targetIssue(segment, target, encoding);
  return { ...base, target, ...(issue ? { issue } : {}) };
}

type BatchEntry = { request: TranslationRequest['segments'][number]; indices: number[] };

function planConsoleBatch(segments: RetroSegment[], cursor: number, codex: boolean) {
  const batch: BatchEntry[] = [];
  const menus = new Map<string, BatchEntry>();
  let chars = 0;
  let bytes = 0;
  for (; cursor < segments.length; cursor++) {
    const segment = segments[cursor]!;
    if (segment.target !== null && !segment.issue) continue;

    // Only identical pending menu labels in this batch may share a response.
    // In particular, never infer a translation from an earlier manual edit.
    const key = codex && segment.category === 'menu'
      ? JSON.stringify([segment.file, segment.source, segment.maxBytes]) : undefined;
    const duplicate = key && menus.get(key);
    if (duplicate) {
      duplicate.indices.push(cursor);
      continue;
    }
    if (batch.length >= (codex ? CODEX_BATCH : BATCH)) break;
    const request = {
      id: segment.id, source: segment.source, protectedTokens: extractProtectedTokens(segment.source),
      context: {
        file: segment.file ?? 'ROM', maxLength: segment.maxBytes, notes: `Limit: ${segment.maxBytes} bytes`,
        ...(segment.category ? { category: segment.category } : {}),
      },
    };
    if (codex) {
      chars += segment.source.length;
      bytes += Buffer.byteLength(JSON.stringify(request)) + 1;
      // Always admit the first item so a large field cannot stall the cursor.
      if (batch.length && (chars > CODEX_SOURCE_CHARS || bytes > CODEX_PAYLOAD_BYTES)) break;
    }
    const entry = { request, indices: [cursor] };
    batch.push(entry);
    if (key) menus.set(key, entry);
  }
  return { batch, next: cursor < segments.length ? cursor : null };
}

function summary(id: string, data: Stored): RetroProjectSummary {
  return {
    id, title: data.profile.title, image: data.image, sourceLanguage: data.profile.sourceLanguage,
    targetLanguage: data.targetLanguage, encoding: data.profile.encoding, total: data.segments.length,
    translated: data.segments.filter((segment) => segment.target !== null && !segment.issue).length,
    ...(data.usage ? { usage: data.usage } : {}),
    ...(data.artifact ? { artifact: data.artifact } : {}),
  };
}

const view = (id: string, data: Stored): RetroProject => ({ ...summary(id, data), segments: data.segments });

function addUsage(previous: Usage | undefined, usage: Usage): Usage {
  return {
    inputTokens: (previous?.inputTokens ?? 0) + usage.inputTokens,
    outputTokens: (previous?.outputTokens ?? 0) + usage.outputTokens,
    ...(usage.costUsd !== undefined || previous?.costUsd !== undefined
      ? { costUsd: (previous?.costUsd ?? 0) + (usage.costUsd ?? 0) } : {}),
  };
}

async function readCue(cue: string): Promise<{ path: string; mode: CdMode }> {
  if ((await stat(cue)).size > 32768) throw new RetroError('VALIDATION_FAILED', 'CUE sheet is too large');
  const lines = (await readFile(cue, 'utf8')).split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !/^REM\s/i.test(line));
  const file = /^FILE\s+"([^"<>:/\\|?*]+\.bin)"\s+BINARY$/i.exec(lines[0] ?? '');
  const track = /^TRACK\s+01\s+MODE([12])\/2352$/i.exec(lines[1] ?? '');
  if (lines.length !== 3 || !file || !track || !/^INDEX\s+01\s+00:00:00$/i.test(lines[2] ?? '')) {
    throw new RetroError('ADAPTER_UNAVAILABLE', 'Only a single-track MODE1/2352 or MODE2/2352 CUE is supported');
  }
  const directory = dirname(cue);
  const requested = resolve(directory, file[1]!);
  const fileInfo = await lstat(requested);
  if (!fileInfo.isFile()) throw new RetroError('PATH_NOT_APPROVED', 'CUE requires a regular BIN in the same folder');
  const path = await realpath(requested);
  if (dirname(path) !== directory) throw new RetroError('PATH_NOT_APPROVED', 'CUE BIN is outside its folder');
  return { path, mode: track[1] === '1' ? 1 : 2 };
}

const cueText = (mode: CdMode): string => `FILE "translated.bin" BINARY\n  TRACK 01 MODE${mode}/2352\n    INDEX 01 00:00:00\n`;

export function emulatorArgs(executable: string, platform: RetroImage['platform'], image: string): string[] {
  const name = basename(executable).toLowerCase().replace(/\.exe$/, '');
  if (platform === 'ps1' && name === 'pcsx-redux') return ['-run', '-iso', image];
  if (platform === 'ps2' && (name === 'play' || name === 'play!')) return ['--disc', image];
  return [image];
}

function startEmulator(executable: string, image: string, platform: RetroImage['platform']): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, emulatorArgs(executable, platform, image), {
      cwd: dirname(executable), shell: false, detached: true, stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

export class RetroWorkspace {
  private readonly selections = new Map<string, Selection>();
  private readonly running = new Set<string>();
  private readonly abort = new AbortController();
  private readonly operations = new Set<Promise<unknown>>();
  private readonly root: string;

  constructor(private readonly options: RetroWorkspaceOptions) {
    this.root = join(options.dataDir, 'retro');
  }

  async dispose(): Promise<void> {
    this.abort.abort();
    await Promise.allSettled(this.operations);
  }

  private async locked<T>(id: string, run: () => Promise<T>): Promise<T> {
    if (this.running.has(id)) throw new RetroError('JOB_ALREADY_RUNNING', 'Console project is busy');
    this.abort.signal.throwIfAborted();
    this.running.add(id);
    const job = Promise.resolve().then(run);
    this.operations.add(job);
    try {
      return await job;
    } finally {
      this.running.delete(id);
      this.operations.delete(job);
    }
  }

  private selected(selection: string): Selection {
    const item = this.selections.get(selection);
    if (!item) throw new RetroError('PATH_NOT_APPROVED', 'Select a console image again');
    return item;
  }

  private async pick(kind: RetroFileKind): Promise<string | null> {
    const selected = await this.options.pickFile(kind);
    if (!selected) return null;
    const path = await realpath(selected);
    if (!(await lstat(path)).isFile()) throw new RetroError('GAME_NOT_FOUND', 'Select a regular file');
    return path;
  }

  private remember(item: Selection) {
    const selection = randomUUID();
    if (this.selections.size >= MAX_SELECTIONS) this.selections.delete(this.selections.keys().next().value!);
    this.selections.set(selection, item);
    return { selection, image: item.image };
  }

  async pickPs3() {
    const folder = await this.options.pickFolder();
    if (!folder) return null;
    const path = await realpath(folder);
    return this.remember({ path, image: (await inspectPs3Folder(path)).image });
  }

  async pickImage() {
    const picked = await this.pick('image');
    if (!picked) return null;
    const cue = extname(picked).toLowerCase() === '.cue' ? await readCue(picked) : undefined;
    const path = cue?.path ?? picked;
    const image = await inspectImage(path, cue?.mode);
    return this.remember({ path, image, ...(cue ? { cueMode: cue.mode } : {}) });
  }

  async template(selection: string): Promise<string | null> {
    const { image } = this.selected(selection);
    if (!image.patch) throw new RetroError('ADAPTER_UNAVAILABLE', 'Raw disc image');
    const folder = await this.options.pickFolder();
    if (!folder) return null;
    const profile: RetroProfile = {
      version: 1, platform: image.platform, title: basename(image.name, extname(image.name)).slice(0, 120),
      sha256: image.sha256, sourceLanguage: 'en', encoding: 'latin1', slots: [],
    };
    const output = join(folder, `babelforge-${image.sha256.slice(0, 12)}.bfretro.json`);
    await writeFile(output, JSON.stringify(profile, null, 2) + '\n', { flag: 'wx' });
    return output;
  }

  async importProfile(selection: string, targetLanguage: string): Promise<RetroProject | null> {
    const { path, image, cueMode } = this.selected(selection);
    if (!image.patch) throw new RetroError('ADAPTER_UNAVAILABLE', 'Raw disc image');
    const profilePath = await this.pick('profile');
    if (!profilePath) return null;
    if ((await stat(profilePath)).size > MAX_PROFILE) throw new RetroError('VALIDATION_FAILED', 'Profile is too large');
    let profile: RetroProfile;
    try {
      profile = RetroProfileSchema.parse(JSON.parse(await readFile(profilePath, 'utf8')));
    } catch {
      throw new RetroError('VALIDATION_FAILED', 'Invalid console profile JSON');
    }
    if (profile.sha256 !== image.sha256 || profile.platform !== image.platform) {
      throw new RetroError('SOURCE_HASH_MISMATCH', 'Profile belongs to another game revision');
    }
    if (profile.sourceLanguage.toLowerCase() === targetLanguage.toLowerCase() || !profile.slots.length) {
      throw new RetroError('VALIDATION_FAILED', 'Choose a different target language and define at least one text slot');
    }
    const id = createHash('sha256').update(JSON.stringify([profile, targetLanguage.toLowerCase()])).digest('hex');
    return this.locked(id, async () => {
      const originals = await this.sourceTexts(path, image, profile, cueMode);
      const segments = profile.slots.map((slot, index): RetroSegment => {
        const bytes = originals[index]!;
        try {
          if (bytes.length !== slot.capacity) throw new Error('Short slot');
          return {
            id: slot.id, source: extractText(bytes, slot, profile.encoding), target: null,
            maxBytes: slot.capacity - Number(slot.terminated),
            ...(slot.category ? { category: slot.category } : {}), ...(slot.file ? { file: slot.file } : {}),
          };
        } catch {
          throw new RetroError('VALIDATION_FAILED', 'Slot does not contain the declared plaintext', slot.id);
        }
      });
      const existing = await this.read(id);
      const data: Stored = existing ? { ...existing, sourcePath: path, image, cueMode }
        : { image, profile, sourcePath: path, targetLanguage, segments, cueMode };
      await this.save(id, data);
      return view(id, data);
    });
  }

  private async sourceTexts(path: string, image: RetroImage, profile: RetroProfile, cueMode?: CdMode): Promise<Buffer[]> {
    if (image.format === 'ps3-folder') {
      const current = await inspectPs3Folder(path);
      if (current.image.sha256 !== image.sha256) throw new RetroError('SOURCE_HASH_MISMATCH', 'PS3 folder changed');
      return readPs3Text(path, current.entries, profile);
    }
    const file = await open(path, 'r');
    try {
      const initialSize = (await file.stat()).size;
      const media = await detectMedia(file, initialSize);
      if (media.format !== image.format || initialSize !== image.bytes || cueMode && cueMode !== media.rawMode) {
        throw new RetroError('SOURCE_HASH_MISMATCH', 'Image changed');
      }
      await checkSlots(file, media, profile, image.bytes);
      const bytes: Buffer[] = [];
      for (const slot of profile.slots) bytes.push(await readLogical(file, media, slot.offset, slot.capacity));
      if (await hashMedia(file) !== image.sha256) throw new RetroError('SOURCE_HASH_MISMATCH', 'Image changed');
      return bytes;
    } finally {
      await file.close();
    }
  }

  private async read(id: string): Promise<Stored | undefined> {
    try {
      return StoredSchema.parse(JSON.parse(await readFile(join(this.root, `${id}.json`), 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private async getData(id: string): Promise<Stored> {
    const data = await this.read(id);
    if (!data) throw new RetroError('WORKSPACE_MISSING', 'Console project not found');
    return data;
  }

  private async save(id: string, data: Stored): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const temp = join(this.root, `.${id}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      await rename(temp, join(this.root, `${id}.json`));
    } finally {
      await rm(temp, { force: true });
    }
  }

  async list(): Promise<RetroProjectSummary[]> {
    let files: string[];
    try {
      files = await readdir(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const projects = [];
    for (const name of files) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const id = name.slice(0, -5);
      const data = await this.read(id);
      if (data) projects.push(summary(id, data));
    }
    return projects.sort((a, b) => a.title.localeCompare(b.title));
  }

  async get(id: string): Promise<RetroProject> {
    return view(id, await this.getData(id));
  }

  async edit(id: string, segmentId: string, target: string) {
    return this.locked(id, async () => {
      const data = await this.getData(id);
      const index = data.segments.findIndex((segment) => segment.id === segmentId);
      if (index < 0) throw new RetroError('VALIDATION_FAILED', 'Console text slot not found');
      const previous = data.segments[index]!;
      if (previous.target !== target) {
        data.segments[index] = withTarget(previous, target, data.profile.encoding);
        delete data.artifact;
        await this.save(id, data);
      }
      return view(id, data);
    });
  }

  async translateBatch(id: string, providerId: string, cursor: number) {
    return this.locked(id, async () => {
      const data = await this.getData(id);
      const { batch, next } = planConsoleBatch(data.segments, cursor, providerId === 'codex');
      if (!batch.length) return { project: view(id, data), next: null };
      const provider = this.options.providers(providerId);
      if (!provider) throw new RetroError('PROVIDER_UNAVAILABLE', 'Configure the selected translation provider');
      const batchId = randomUUID();
      const result = await provider.translate({
        batchId, sourceLang: data.profile.sourceLanguage, targetLang: data.targetLanguage,
        glossary: [], characters: [],
        styleGuide: `Keep all placeholders. The destination ROM uses ${data.profile.encoding}. Follow each field's byte limit; use concise wording.`,
        segments: batch.map(({ request }) => request),
      }, this.abort.signal);
      if (!result.ok) throw new RetroError(result.error.code, result.error.message);
      const response = TranslationResponseSchema.safeParse(result.value);
      if (!response.success || response.data.batchId !== batchId) throw new RetroError('PROVIDER_BAD_RESPONSE', 'Invalid console batch response');
      const targets = new Map(response.data.items.map(({ id: item, target }) => [item, target]));
      if (targets.size !== batch.length || response.data.items.length !== batch.length || batch.some(({ request }) => !targets.has(request.id))) {
        throw new RetroError('PROVIDER_BAD_RESPONSE', 'Console batch response IDs do not match');
      }
      for (const { request, indices } of batch) {
        const target = targets.get(request.id)!;
        for (const index of indices) {
          const segment = data.segments[index]!;
          data.segments[index] = target.length > 4096
            ? { ...segment, target: null, issue: 'capacity' } : withTarget(segment, target, data.profile.encoding);
        }
      }
      if (response.data.usage) data.usage = addUsage(data.usage, response.data.usage);
      delete data.artifact;
      await this.save(id, data);
      return { project: view(id, data), next };
    });
  }

  async export(id: string): Promise<RetroProject | null> {
    return this.locked(id, async () => {
      const data = await this.getData(id);
      const { profile, image } = data;
      const blocked = data.segments.find((segment) => segment.target === null || targetIssue(segment, segment.target, profile.encoding));
      if (blocked) throw new RetroError('TRANSLATION_INCOMPLETE', 'Complete the console project before export', blocked.id);
      if (!image.patch) throw new RetroError('ADAPTER_UNAVAILABLE', 'Unsupported disc layout');
      const folder = await this.options.pickFolder();
      if (!folder) return null;
      const targets = profile.slots.map((slot, index) => {
        const output = Buffer.alloc(slot.capacity, slot.terminated ? 0 : 32);
        Buffer.from(data.segments[index]!.target!, profile.encoding === 'utf8' ? 'utf8' : 'latin1').copy(output);
        return { offset: slot.offset, data: output };
      });
      if (image.format === 'ps3-folder') {
        const { sourcePath } = data;
        await assertOutsideSource(sourcePath, folder);
        const tree = await inspectPs3Folder(sourcePath);
        if (tree.image.sha256 !== image.sha256) throw new RetroError('SOURCE_HASH_MISMATCH', 'PS3 folder changed');
        await readPs3Text(sourcePath, tree.entries, profile);
        const dir = await mkdtemp(join(folder, 'Babelforge-retro-'));
        const imagePath = join(dir, 'Translated PS3');
        const patch = join(dir, 'Translation patch');
        try {
          const { hash, manifest } = await exportPs3Folder(sourcePath, imagePath, patch, tree, profile, targets, data.targetLanguage);
          const artifact: Artifact = { image: imagePath, patch, manifest, sha256: hash };
          await this.save(id, { ...data, artifact });
          return view(id, { ...data, artifact });
        } catch (error) {
          await rm(dir, { recursive: true, force: true });
          throw error;
        }
      }
      const source = await open(data.sourcePath, 'r');
      try {
        if ((await source.stat()).size !== image.bytes) throw new RetroError('SOURCE_HASH_MISMATCH', 'Image changed');
        const media = await detectMedia(source, image.bytes);
        await checkSlots(source, media, profile, image.bytes);
        const changes = await prepareEdits(source, image, targets);
        const dir = await mkdtemp(join(folder, 'Babelforge-retro-'));
        const extension = image.format === 'gb-rom' && extname(image.name).toLowerCase() === '.gbc' ? '.gbc' : IMAGE_EXTENSION[image.format];
        const output = join(dir, `translated${extension}`);
        const patch = join(dir, `translation.${image.patch}`);
        const manifest = join(dir, 'translation.json');
        const cue = data.cueMode ? join(dir, 'translated.cue') : undefined;
        try {
          const sha256 = await writeOutput(source, image, changes, output, patch);
          if (cue && data.cueMode) await writeFile(cue, cueText(data.cueMode), { flag: 'wx' });
          const artifact: Artifact = { image: output, patch, manifest, sha256, ...(cue ? { cue } : {}) };
          await writeFile(manifest, JSON.stringify({
            version: 1, title: profile.title, platform: image.platform, sourceLanguage: profile.sourceLanguage,
            targetLanguage: data.targetLanguage, sourceSha256: image.sha256, targetSha256: sha256, patch: basename(patch), ...(cue ? { cue: basename(cue) } : {}),
          }, null, 2) + '\n', { flag: 'wx' });
          await this.save(id, { ...data, artifact });
          return view(id, { ...data, artifact });
        } catch (error) {
          await Promise.allSettled([output, patch, manifest, ...(cue ? [cue] : [])].map((path) => rm(path, { force: true })));
          throw error;
        }
      } finally {
        await source.close();
      }
    });
  }

  async launch(id: string): Promise<boolean> {
    return this.locked(id, async () => {
      const { artifact, cueMode, image: original } = await this.getData(id);
      if (!artifact) throw new RetroError('BUILD_FAILED', 'Export the console project first');
      const exe = await this.pick('emulator');
      if (!exe) return false;
      if (process.platform === 'win32' && extname(exe).toLowerCase() !== '.exe') throw new RetroError('PATH_NOT_APPROVED', 'Select a Windows executable');
      const launch = this.options.launch ?? ((program, media) => startEmulator(program, media, original.platform));
      if (original.format === 'ps3-folder') {
        const current = await inspectPs3Folder(artifact.image);
        if (current.image.sha256 !== artifact.sha256) throw new RetroError('SOURCE_HASH_MISMATCH', 'Exported PS3 folder was modified');
        await launch(exe, ps3Boot(artifact.image));
        return true;
      }
      const image = await open(artifact.image, 'r');
      try {
        if (!(await image.stat()).isFile() || await hashMedia(image) !== artifact.sha256) {
          throw new RetroError('SOURCE_HASH_MISMATCH', 'Exported image was modified');
        }
      } finally {
        await image.close();
      }
      if (artifact.cue && (!cueMode || await readFile(artifact.cue, 'utf8') !== cueText(cueMode))) {
        throw new RetroError('SOURCE_HASH_MISMATCH', 'Exported CUE was modified');
      }
      await launch(exe, artifact.cue ?? artifact.image);
      return true;
    });
  }
}

export function retroFailure(error: unknown): { ok: false; error: BfError } {
  if (error instanceof RetroError) {
    return {
      ok: false, error: { code: error.code, message: error.message, ...(error.hint ? { hint: error.hint } : {}) },
    };
  }
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return { ok: false, error: {
    code: code === 'EACCES' || code === 'EPERM' ? 'PATH_NOT_APPROVED' : code === 'ENOENT' ? 'GAME_NOT_FOUND' : 'BUILD_FAILED',
    message: 'Console workspace operation failed',
  } };
}

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSegment, runAdapterConformance } from '@babelforge/adapter-kit';
import { CompatibilityReportSchema, type AdapterContext } from '@babelforge/contracts';
import adapter from '../src/index.js';
import { encodeText, newMember, pack, readText, unpack } from '../src/archive.js';
import { parseDocument, prepareExportTarget } from '../src/strings.js';

const hd = 'Build/Final/BioshockHD.exe';
const bundle = 'ContentBaked/pc/Localizedint.lbf';
let root: string, fixtureDir: string, workDir: string, ctx: AdapterContext;

async function put(file: string, data: Buffer | string = '') {
  const path = join(fixtureDir, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
}

function sample(wide = true, compact = false) {
  const entries = [
    newMember('Gui.int', Buffer.from('\ufeff[Menu]\r\nStart=Start game\r\nStart=Resume\r\n','utf16le'), wide),
    newMember('ChallengeRoom.int', Buffer.from('[Test]\r\nLines=((Text="Look, here!",Speaker="Ada",Cue="Audio_1"),(Text="Go %1"))\r\n'), wide),
    newMember('Editor.int', Buffer.from('Label=Not visible'), wide),
    newMember('Opaque.bin', Buffer.from([1, 2, 0, 255]), wide),
  ];
  return pack(compact ? entries.map(e => newMember(e.name,
    e.name === 'Opaque.bin' || e.name === 'Gui.int' ? e.data : Buffer.from(e.data.toString(), 'utf16le'), true, true)) : entries);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bf-legacy-'));
  fixtureDir = join(root, 'game');
  workDir = join(root, 'work');
  await mkdir(workDir);
  ctx = {
    game: { id: 'manual:legacy', installDir: fixtureDir, executables: [] },
    project: { id: '01HZZZZZZZZZZZZZZZZZZZZZZZ', languages: { source: 'en', target: 'pt-BR' } },
    workDir, signal: new AbortController().signal,
  } as AdapterContext;
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('UE2, Vengeance and UE3 localized text', () => {
  it.each([
    ['Builds/Release/Bioshock.exe', 'Content/Localizedint.lbf'],
    ['SP/Builds/Binaries/Bioshock2.exe', 'SP/Content/Localizedint.lbf'],
    ['Builds/Binaries/Bioshock2.exe', 'Content/Localizedint.lbf'],
    [hd, bundle],
    ['Build/Final/BioShock2HD.exe', bundle],
  ] as const)('round-trips %s and ignores multiplayer and foreign archives', async (exe, file) => {
    await put(exe);
    await put(file, sample(exe.includes('Final'), /bioshock2/i.test(exe)));
    await put('MP/Builds/Binaries/Bioshock2.exe');
    await put('MP/Content/Localizedint.lbf', sample());
    await put(file.replace('int.', 'fra.'), 'not an English bundle');
    const report = CompatibilityReportSchema.parse(await adapter.inspect(ctx));
    expect(report.engine.engine).toBe('unreal-2');
    expect(report.estimatedSegments).toBe(5);
    expect((await adapter.extract(ctx)).map(s => s.source)).toEqual(['Start game', 'Resume', 'Look, here!', 'Ada', 'Go %1']);
    expect(await runAdapterConformance(adapter, { fixtureDir, workDir })).toEqual({ level: 'L2', failures: [] });
  });

  it('round-trips the Infinite campaign and all three DLC directories', async () => {
    await put('Binaries/Win32/BioshockInfinite.exe');
    await put('Engine/Localization/INT/Core.int', '[Core]\nPrompt=Try again');
    await put('XGame/Localization/INT/Arc_GFxMovies.INT', '\ufeff[HUD]\nTip="Press <Mapping=Jump>"');
    await put('XGame/Localization/FRA/Arc.FRA', 'Label=Bonjour');
    for (const dlc of ['DLCA', 'DLCB', 'DLCC']) {
      await put('DLC/' + dlc + '/Localization/INT/Arc_BinkMovieSubtitles.INT', '[Movie]\nLine=Welcome');
    }
    expect((await adapter.inspect(ctx)).engine.engine).toBe('unreal-3');
    const rows = await adapter.extract(ctx);
    expect(rows).toHaveLength(5);
    expect(await runAdapterConformance(adapter, { fixtureDir, workDir })).toEqual({ level: 'L2', failures: [] });
    const translated = rows.map(s => ({ ...buildSegment(s), status: 'translated' as const, target: 'Ação ' + s.source }));
    expect((await adapter.apply(ctx, translated)).appliedFiles).toHaveLength(5);
    await adapter.build(ctx);
    expect((await adapter.verify(ctx, translated)).ok).toBe(true);
    ctx.project.languages.source = 'fr';
    expect((await adapter.extract(ctx)).map(s => s.source)).toEqual(['Bonjour']);
  });

  it.each(['System/Example.exe', 'Binaries/Win64/AnotherGame.exe'])('reuses the parser for %s', async exe => {
    await put(exe);
    const dir = exe.startsWith('System') ? 'System/' : 'Engine/Localization/INT/';
    await put(dir + 'Core.int', '[Core]\nGreeting=Hello');
    await put(dir + 'Engine.int', '[Core]\nClose=Exit');
    expect((await adapter.extract(ctx)).map(s => s.source)).toEqual(['Hello', 'Exit']);
    expect(await runAdapterConformance(adapter, { fixtureDir, workDir })).toEqual({ level: 'L2', failures: [] });
  });

  it('updates marked text only, including escaped quotes, gamepad macros, config and timed cues', async () => {
    await put(hd);
    const config = 'ContentBaked/pc/ConfigINI.IBF';
    const movie = 'ContentBaked/pc/BinkMovies/Story_INT.srt';
    const srt = '\ufeff1\r\n00:00:00,100 --> 00:00:01,200\r\n<i>Hello!</i>\r\nGo!\r\n';
    await put(movie, Buffer.from(srt, 'utf16le'));
    await put('ContentBaked/pc/BinkMovies/Story_ESP.srt', 'ignored');
    await put(config, pack([
      newMember('Quests.ini', Buffer.from('[Q]\r\nQuestHints=(HintName="Internal",Text="Find %item%")\r\n'), true),
      newMember('Settings.ini', Buffer.from('Text=Not visible'), true),
    ]));
    await put(bundle, sample());
    const raw = await adapter.extract(ctx);
    expect(raw).toHaveLength(8);
    const values: Record<string, string> = {
      'Start game': 'Novo jogo', 'Look, here!': 'Olhe, "aqui"!', 'Find %item%': 'Ache %item%', '<i>Hello!</i>': '<i>Olá!</i>',
    };
    const targets = raw.map(s => ({ ...buildSegment(s), target: values[s.source] ?? '', status: values[s.source] ? 'reviewed' as const : 'draft' as const }));
    expect((await adapter.apply(ctx, targets)).appliedSegments).toBe(4);
    await adapter.build(ctx);
    expect((await adapter.verify(ctx, targets)).ok).toBe(true);
    const built = (file: string) => readFile(join(workDir, 'build', file));
    expect((await built(movie)).toString('utf16le')).toBe(srt.replace('Hello!', 'Olá!'));
    const rebuilt = unpack(await built(bundle));
    expect(rebuilt[3]!.data).toEqual(Buffer.from([1, 2, 0, 255]));
    expect(rebuilt[1]!.data.toString()).toContain('Text="Olhe, \\"aqui\\"!",Speaker="Ada",Cue="Audio_1"');
    expect(unpack(await built(config))[0]!.data.toString()).toContain('HintName="Internal",Text="Ache %item%"');
    expect(await readFile(join(fixtureDir, bundle))).toEqual(sample());
    await writeFile(join(workDir, 'build', bundle), sample());
    expect((await adapter.verify(ctx, targets)).ok).toBe(false);
    await expect(adapter.apply(ctx, [{ ...targets[0]!, status: 'translated', sourceHash: '0'.repeat(64) }])).rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
    await expect(adapter.apply({ ...ctx, workDir: fixtureDir }, targets)).rejects.toThrow();
  });

  it('reports missing sources and malformed maps without fabricating a translation', async () => {
    await put(hd);
    await put('ContentBaked/pc/Maps/Empty.bsm', 'broken map');
    await put(bundle, pack([newMember('Gui.int', Buffer.from('Key=123'), true)]));
    const report = await adapter.inspect(ctx);
    expect(report.blockers[0]?.code).toBe('ADAPTER_UNAVAILABLE');
    expect(report.warnings.join(' ')).toContain('map packages');
    expect(await adapter.detect({ ...ctx, game: { ...ctx.game, executables: ['Other.exe'] } })).toBe(0);
  });

  it('rejects malformed data, unrepresentable characters and changed placeholders', () => {
    const b = sample();
    expect(() => unpack(b.subarray(0, -1))).toThrow();
    expect(() => unpack(Buffer.concat([b,b]))).toThrow();
    expect(() => unpack(Buffer.from([3,46,47,0,0,0,0,0]))).toThrow();
    expect(() => readText(Buffer.from([255,254,1]))).toThrow();
    expect(() => readText(Buffer.from('binary\0data'))).toThrow();
    const prose = 'Ação em “código” – €';
    expect(readText(encodeText(prose,'windows-1252')).text).toBe(prose);
    const value = 'Use <Mapping=Action> \\R $(name) %credits |slot| {0}';
    const row = buildSegment(parseDocument('Foo.int', '', Buffer.from('Line=' + value), 'windows-1252').slots[0]!.segment);
    expect(prepareExportTarget({ ...row, target: 'Olá ' + value })).toContain('Olá');
    for (const target of [value + '🤓', value + '\nX=Y', value.replace('%credits', ''), value.replace('Mapping', 'Map')]) {
      expect(() => prepareExportTarget({ ...row, target })).toThrow();
    }
  });
});

it('preserves UE3 nested subtitles, speaker, escaped quotes and paths', () => {
  const text = String.raw`[Scene]
Subtitles[0]=(Subtitle=(Speaker=\"Alex\",Subtitle=\"Don&bs;\'t lose &bs;\"this&bs;\".\"))
Item=(ItemName=\"Ticket\",ItemCategory=\"Papers\",Identifier=\"Internal_1\")`;
  const parse = (b: Buffer) => parseDocument('Arc.INT', '', b, 'utf-8');
  const doc = parse(Buffer.from(text));
  expect(doc.slots.map(x => x.segment.source)).toEqual(['Alex', 'Don\'t lose "this".', 'Ticket', 'Papers']);
  const target = 'Não perca "isto".';
  const out = doc.render(new Map([[doc.slots[1]!.segment.id, target]]));
  expect(out.toString()).toContain('Identifier=\\"Internal_1\\"');
  expect(parse(out).slots[1]!.segment.source).toBe(target);
});

it.each([true, false])('discovers an unrelated campaign and detects each archive by its own bytes (%s)', async compact => {
  await put('Builds/Release/Harbour.exe');
  await put('Content/LocalizedINT.LBF', sample(true, compact));
  expect(await adapter.detect(ctx)).toBe(0);
  const data = Buffer.from('[Item]\nDescription=Find the lighthouse', compact ? 'utf8' : 'utf16le');
  await put('Content/ConfigINI.ibf', pack([newMember('Quests.ini', data, true, !compact)]));
  expect((await adapter.inspect(ctx)).estimatedSegments).toBe(6);
  expect((await adapter.extract(ctx)).map(row => row.source)).toContain('Find the lighthouse');
  expect(await runAdapterConformance(adapter, { fixtureDir, workDir })).toEqual({ level: 'L2', failures: [] });
});

it('discovers loose UE3 localization and DLC without an Engine folder or named title', async () => {
  await put('Binaries/Win64/Aurora.exe');
  await put('AuroraGame/Localization/INT/Story.INT', '[Main]\nEntry=(DisplayName="New mission",Id="Object_1")');
  await put('DLC/Chapter 1/Localization/INT/Story.int', '[Main]\nEntry=(Text=\\"Find the gate\\",Id=\\"Object_2\\")');
  await put('MPGame/Localization/INT/Server.int', '[Server]\nTitle=Ignore');
  await put('Saved/Localization/INT/Old.int', '[Backup]\nTitle=Ignore');
  expect(await adapter.detect(ctx)).toBeGreaterThan(0);
  expect((await adapter.extract(ctx)).map(row => row.source).sort()).toEqual(['Find the gate', 'New mission']);
  expect(await runAdapterConformance(adapter, { fixtureDir, workDir })).toEqual({ level: 'L2', failures: [] });
});

import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EngineDetector, GameInstall } from '@babelforge/contracts';
import {
  EngineDetectorRegistry, buildDetection, createDefaultRegistry, fixtureJsonDetector, scoreEvidences,
  stubProtectionDetector,
} from '../src/index.js';

let dir: string;
const game = (): GameInstall => ({
  id: 'manual:t', store: 'manual', title: 'T', installDir: dir, executables: [], detectedAt: new Date().toISOString(),
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bf-det-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const ev = (weight: number) => ({ kind: 'file' as const, path: 'x', weight });
const fake = (engine: 'godot' | 'renpy', weight: number | null): EngineDetector => ({
  engine,
  detect: async () => (weight === null ? null : buildDetection(engine, [ev(weight)])),
});

describe('scoring', () => {
  it('sums weights and saturates at 1', () => {
    expect(scoreEvidences([])).toBe(0);
    expect(scoreEvidences([ev(0.2), ev(0.3)])).toBe(0.5);
    expect(scoreEvidences([ev(0.7), ev(0.6), ev(0.5)])).toBe(1);
  });
});

describe('EngineDetectorRegistry', () => {
  it('orders by confidence, drops nulls and throwing detectors', async () => {
    const r = new EngineDetectorRegistry()
      .register(fake('godot', 0.3))
      .register(fake('renpy', 0.9))
      .register({ engine: 'gamemaker', detect: async () => { throw new Error('boom'); } })
      .register({ engine: 'creation', detect: async () => null });
    const out = await r.detectAll(game());
    expect(out.map((d) => d.engine)).toEqual(['renpy', 'godot']);
  });

  it('keeps registration order on ties', async () => {
    const r = new EngineDetectorRegistry().register(fake('godot', 0.5)).register(fake('renpy', 0.5));
    expect((await r.detectAll(game())).map((d) => d.engine)).toEqual(['godot', 'renpy']);
  });
});

describe('fixture-json detector', () => {
  it('detects a valid signature with full confidence', async () => {
    await writeFile(join(dir, 'babelforge-fixture.json'), JSON.stringify({ engine: 'fixture-json', version: '1.0.0' }));
    const out = await createDefaultRegistry().detectAll(game());
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ engine: 'fixture-json', version: '1.0.0', confidence: 1 });
    expect(out[0]!.evidences.map((e) => e.kind)).toEqual(['file', 'signature']);
  });

  it('returns null without signature, with wrong engine or with invalid JSON', async () => {
    expect(await fixtureJsonDetector.detect(game())).toBeNull();
    await writeFile(join(dir, 'babelforge-fixture.json'), JSON.stringify({ engine: 'other' }));
    expect(await fixtureJsonDetector.detect(game())).toBeNull();
    await writeFile(join(dir, 'babelforge-fixture.json'), '{nope');
    expect(await fixtureJsonDetector.detect(game())).toBeNull();
  });
});

describe('stub protection detector', () => {
  it('reports clear with no evidences', async () => {
    expect(await stubProtectionDetector.detect(game())).toEqual({
      encrypted: [], anticheat: [], signed: [], verdict: 'clear',
    });
  });
});

describe('Unity IL2CPP detector', () => {
  it('matches a Windows installation with a game-specific data folder', async () => {
    const root = ["Sample Game.exe", "UnityPlayer.dll", "GameAssembly.dll"];
    const data = join(dir, "Sample Game_Data");
    await mkdir(join(data, "il2cpp_data"), { recursive: true });
    await Promise.all([...root.map((name) => writeFile(join(dir, name), "")), writeFile(join(data, "globalgamemanagers"), "")]);
    const [detection] = await createDefaultRegistry().detectAll(game());
    expect(detection).toMatchObject({ engine: 'unity-il2cpp', confidence: 1 });
  });

  it('ignores copied Unity DLLs without a game and its data folder', async () => {
    await Promise.all(["UnityPlayer.dll", "GameAssembly.dll"].map((name) => writeFile(join(dir, name), "")));
    expect(await createDefaultRegistry().detectAll(game())).toEqual([]);
  });
});

describe('Unity Mono detector', () => {
  it.each([
    { exe: true, assembly: true, gameAssembly: false, expected: ['unity-mono'] },
    { exe: false, assembly: true, gameAssembly: false, expected: [] },
    { exe: true, assembly: false, gameAssembly: false, expected: [] },
    { exe: true, assembly: true, gameAssembly: true, expected: ['unity-il2cpp'] },
  ])('classifies the Windows layout with %j', async ({ exe, assembly, gameAssembly, expected }) => {
    const data = join(dir, 'Sample Game_Data');
    const managed = join(data, 'MANAGED');
    await mkdir(managed, { recursive: true });
    await writeFile(join(dir, 'UnityPlayer.dll'), '');
    await writeFile(join(data, 'globalgamemanagers'), '');
    if (exe) await writeFile(join(dir, 'sample game.EXE'), '');
    if (assembly) await writeFile(join(managed, 'Assembly-CSharp.dll'), '');
    if (gameAssembly) {
      await mkdir(join(data, 'il2cpp_data'));
      await writeFile(join(dir, 'GameAssembly.dll'), '');
    }
    expect((await createDefaultRegistry().detectAll(game())).map(({ engine }) => engine)).toEqual(expected);
  });
});

describe('Skyrim detector', () => {
  it.each(['TESV.exe', 'SkyrimSE.exe', 'SkyrimVR.exe'])('detects %s with the base master', async (exe) => {
    const data = join(dir, 'Data');
    await mkdir(data);
    await writeFile(join(dir, exe), '');
    expect(await createDefaultRegistry().detectAll(game())).toEqual([]);
    await writeFile(join(data, 'SKYRIM.ESM'), '');
    expect(await createDefaultRegistry().detectAll(game())).toMatchObject([{ engine: 'creation', confidence: 1 }]);
  });
});

describe('Ren’Py detector', () => {
  it('requires the runtime signature and game directory', async () => {
    await mkdir(join(dir, 'renpy'));
    await mkdir(join(dir, 'game'));
    expect(await createDefaultRegistry().detectAll(game())).toEqual([]);
    await writeFile(join(dir, 'renpy', 'bootstrap.py'), '# synthetic runtime signature');
    const [detection] = await createDefaultRegistry().detectAll(game());
    expect(detection).toMatchObject({ engine: 'renpy', confidence: 0.95 });
    expect(detection!.evidences.map((e) => e.path)).toEqual(['game', 'renpy/bootstrap.py']);
  });
});


describe('RPG Maker detector', () => {
  it.each([
    ['rpgmaker-mv', 'www', 'rpg_core.js'],
    ['rpgmaker-mz', '', 'rmmz_core.js'],
  ])('recognizes the engine marker and readable database for %s', async (engine, prefix, marker) => {
    const root = join(dir, prefix);
    await mkdir(join(root, 'js'), { recursive: true });
    await mkdir(join(root, 'data'), { recursive: true });
    await writeFile(join(root, 'js', marker), '// Synthetic marker');
    expect((await createDefaultRegistry().detectAll(game())).some((item) => item.engine === engine)).toBe(false);
    await writeFile(join(root, 'data/System.json'), '{}');
    expect(await createDefaultRegistry().detectAll(game())).toMatchObject([{ engine, confidence: 1 }]);
  });
});

describe('Legacy Unreal campaign discovery', () => {
  it.each([
    ['Builds/Release/Bioshock.exe', 'Content', 'unreal-2'],
    ['SP/Builds/Binaries/Bioshock2.exe', 'SP/Content', 'unreal-2'],
    ['Build/Final/BioshockHD.exe', 'ContentBaked/PC', 'unreal-2'],
    ['Build/Final/BIOSHOCK2HD.EXE', 'ContentBaked/pc', 'unreal-2'],
    ['Binaries/Win32/BioShockInfinite.exe','XGame/Localization', 'unreal-3'],
    ['Binaries/Win64/Other.exe','Engine/Localization', 'unreal-3'],
    ['Binaries\\Win64\\Aurora.exe', 'AuroraGame/LocALIzation/INT', 'unreal-3'],
  ])('requires both executable layout and content for %s', async (exe, path, engine) => {
    const install = { ...game(), executables: [exe] };
    const registry = createDefaultRegistry();
    expect(await registry.detectAll(install)).toEqual([]);
    await mkdir(join(dir, path), { recursive: true });
    expect((await registry.detectAll(install))[0]?.engine).toBe(engine);
  });

  it('requires both archive markers for unknown campaign executables', async () => {
    const install = { ...game(), executables: ['Builds/Release/Harbour.exe'] };
    const registry = createDefaultRegistry();
    await mkdir(join(dir, 'Content'));
    await writeFile(join(dir, 'Content/LocalizedINT.LBF'), '');
    expect(await registry.detectAll(install)).toEqual([]);
    await writeFile(join(dir, 'Content/ConfigINI.ibf'), '');
    expect((await registry.detectAll(install))[0]?.engine).toBe('unreal-2');
  });

  it('rejects multiplayer-only installs and incomplete System folders', async () => {
    const registry = createDefaultRegistry();
    await mkdir(join(dir, 'MP/Content'), { recursive: true });
    expect(await registry.detectAll({ ...game(), executables: ['MP/Builds/Binaries/Bioshock2.exe'] })).toEqual([]);
    await mkdir(join(dir, 'System'));
    const install = { ...game(), executables: ['System/Other.exe'] };
    await writeFile(join(dir, 'System/Core.int'), '');
    expect(await registry.detectAll(install)).toEqual([]);
    await writeFile(join(dir, 'System/ENGINE.INT'), '');
    expect((await registry.detectAll(install))[0]?.engine).toBe('unreal-2');
  });
});

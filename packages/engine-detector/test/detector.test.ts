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

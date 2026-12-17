import { describe, expect, it } from 'vitest';
import { legacyUnrealLayout } from '../src/unreal.js';

describe('legacy Unreal installation roots', () => {
  it.each([
    ['Build/Final/BioshockHD.exe', 'bioshock', 'contentbaked/pc'],
    ['Build/Final/Bioshock2HD.exe', 'bioshock2', 'contentbaked/pc'],
    ['Builds/Release/Bioshock.exe', 'bioshock', 'content'],
    ['SP/Builds/Binaries/Bioshock2.exe', 'bioshock2', 'sp/content'],
    ['Builds/Binaries/Bioshock2.exe', 'bioshock2', 'content'],
  ])('resolves the content tree for %s', (executable, title, content) => {
    const path = executable.replaceAll('/', '\\');
    expect(legacyUnrealLayout(['MP/Builds/Binaries/Bioshock2.exe', path]))
      .toEqual({ engine: 'unreal-2', title, content, executable });
  });

  it('uses a specific match ahead of a generic helper', () => {
    const executable = 'Binaries/Win32/BioShockInfinite.exe';
    expect(legacyUnrealLayout(['System/Setup.exe', 'Binaries/Utility.exe', executable]))
      .toEqual({ engine: 'unreal-3', title: 'infinite', executable });
  });

  it('recognizes generic Unreal paths without assuming a BioShock layout', () => {
    expect(legacyUnrealLayout(['System/Game.exe'])).toEqual({ engine: 'unreal-2', executable: 'System/Game.exe' });
    expect(legacyUnrealLayout(['Binaries/Win64/Game.exe'])).toEqual({ engine: 'unreal-3', executable: 'Binaries/Win64/Game.exe' });
    expect(legacyUnrealLayout(['MP/Builds/Binaries/Bioshock2.exe', '../System/Game.exe'])).toBeUndefined();
  });
});

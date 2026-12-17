/** Windows paths relative to the selected installation. Never select BioShock 2's MP tree. */
export interface LegacyUnrealLayout {
  engine: 'unreal-2' | 'unreal-3';
  executable: string;
  content?: string;
  title?: 'bioshock' | 'bioshock2' | 'infinite';
}

export function legacyUnrealLayout(executables: readonly string[]): LegacyUnrealLayout | undefined {
  for (const path of executables) {
    const executable = path.replaceAll('\\', '/');
    const hd = /^build\/final\/bioshock(2?)hd\.exe$/i.exec(executable);
    if (hd) return { executable, engine: 'unreal-2', title: hd[1] ? 'bioshock2' : 'bioshock', content: 'contentbaked/pc' };
    if (/^builds\/release\/bioshock\.exe$/i.test(executable)) {
      return { executable, engine: 'unreal-2', title: 'bioshock', content: 'content' };
    }
    if (/^(?:sp\/)?builds\/binaries\/bioshock2\.exe$/i.test(executable)) {
      return { executable, engine: 'unreal-2', title: 'bioshock2', content: /^sp\//i.test(executable) ? 'sp/content' : 'content' };
    }
    if (/^binaries\/win(?:32|64)\/bioshockinfinite\.exe$/i.test(executable)) {
      return { executable, engine: 'unreal-3', title: 'infinite' };
    }
  }
  // Prefer the campaign binary to launchers and tools. Directory names alone
  // are only candidates. Both the detector and adapter require evidence below.
  const candidates = executables.map(p => p.replaceAll('\\', '/'))
    .filter(p => !/(?:^|\/)(?:setup|unins\d*|unrealed|unrealfrontend|swarmagent|.*(?:launcher|crashreporter|redist))\.exe$/i.test(p));
  for (const executable of candidates) {
    if (/^build\/final\/[^/]+\.exe$/i.test(executable)) {
      return { executable, engine: 'unreal-2', content: 'contentbaked/pc' };
    }
    if (/^(?:sp\/)?builds\/(?:release|binaries)\/[^/]+\.exe$/i.test(executable)) {
      return { executable, engine: 'unreal-2', content: /^sp\//i.test(executable) ? 'sp/content' : 'content' };
    }
  }
  const ue3 = candidates.find(p => /^binaries\/win(?:32|64)\/[^/]+\.exe$/i.test(p))
    ?? candidates.find(p => /^binaries\/[^/]+\.exe$/i.test(p));
  if (ue3) return { executable: ue3, engine: 'unreal-3' };
  const ue2 = candidates.find(p => /^system\/[^/]+\.exe$/i.test(p));
  return ue2 ? { executable: ue2, engine: 'unreal-2' } : undefined;
}

export interface LegacyUnrealMarker {
  path: string;
  kind: 'file' | 'dir';
}

/** Alternative sets of required markers, relative to the selected game. */
export function legacyUnrealMarkers(layout: LegacyUnrealLayout, roots: Iterable<string>): LegacyUnrealMarker[][] {
  const file = (path: string): LegacyUnrealMarker => ({ kind: 'file', path });
  const dir = (path: string): LegacyUnrealMarker => ({ kind: 'dir', path });
  if (layout.content) {
    if (layout.title) return [[dir(layout.content)]];
    return [[file(layout.content + '/localizedint.lbf'), file(layout.content + '/configini.ibf')]];
  }
  if (layout.engine === 'unreal-2') return [[file('system/core.int'), file('system/engine.int')]];
  const markers = [[dir('engine/localization')]];
  for (const name of new Set(roots)) {
    if (/^[\w .-]*game$/i.test(name) && !/^mpgame$/i.test(name)) markers.push([dir(name + '/localization')]);
  }
  return markers;
}

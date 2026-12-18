import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { PatchManifest } from '@babelforge/contracts';

export function releaseSheet(patch: PatchManifest, installer: string, installerSha256: string, previous?: PatchManifest) {
  const oldFiles = new Map(previous?.operations.map((file) => [file.path, file]));
  const added: string[] = [];
  const changed: string[] = [];
  for (const file of patch.operations) {
    const before = oldFiles.get(file.path);
    if (!before) added.push(file.path);
    else if (before.targetHash !== file.targetHash || before.sourceHash !== file.sourceHash) changed.push(file.path);
    oldFiles.delete(file.path);
  }
  const files = patch.operations.map(({ path, targetHash }) => [path, targetHash] as const)
    .sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return {
    schemaVersion: 1,
    patchId: patch.patchId,
    name: patch.name,
    version: patch.version,
    generator: patch.generator,
    revision: createHash('sha256').update(JSON.stringify(files)).digest('hex'),
    createdAt: patch.createdAt,
    language: patch.language,
    game: { title: patch.game.title, stores: patch.game.stores, compatibleBuilds: patch.game.compatibleBuilds },
    authors: patch.authors,
    license: patch.translationLicense,
    installer: { name: basename(installer), sha256: installerSha256 },
    changes: { added, changed, removed: [...oldFiles.keys()] },
  };
}

/** A readable attachment for releasing the translation alongside its installer. */
export function releaseNotes(sheet: ReturnType<typeof releaseSheet>): string {
  const lines = [
    sheet.name,
    sheet.game.title + ' • ' + sheet.language.source + ' → ' + sheet.language.target,
    'Version ' + sheet.version,
    'Babelforge ' + sheet.generator.version + (sheet.generator.commit ? ' (' + sheet.generator.commit.slice(0, 12) + ')' : ''),
    'Revision ' + sheet.revision,
    'Created ' + sheet.createdAt,
    'Authors ' + sheet.authors.join(', '),
    'License ' + sheet.license,
    '',
    'Installer ' + sheet.installer.name,
    'SHA-256 ' + sheet.installer.sha256,
    '',
    'Compatible game builds',
    ...sheet.game.compatibleBuilds.map((build) => [
      build.storeBuildId, build.anchorFile, 'SHA-256 ' + build.anchorHash,
    ].filter(Boolean).join(' · ')),
    '',
    'Changes since the previous export',
  ];
  for (const [label, paths] of Object.entries(sheet.changes)) {
    lines.push(label[0]!.toUpperCase() + label.slice(1) + ' (' + paths.length + ')');
    lines.push(...paths.map((path) => '  ' + path));
  }
  return lines.join('\n') + '\n';
}

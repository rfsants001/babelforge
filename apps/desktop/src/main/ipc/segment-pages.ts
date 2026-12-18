import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { SegmentSchema, SegmentStatusSchema, type Segment, type SegmentStatus } from '@babelforge/contracts';
import { atomicReplace, decodeSegment } from '@babelforge/workspace';

type Counts = Partial<Record<SegmentStatus, number>>;
type Resource = { file: string; bytes: Buffer; rows: Row[] };
interface Row { resource: Resource; start: number; end: number; status: SegmentStatus }
interface Index { signature: string; rows: Row[]; byId: Map<string, Row>; files: Set<string>; counts: Counts }

async function inventory(dir: string) {
  const names = (await readdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
    return [] as string[];
  })).filter(n => n.endsWith('.jsonl')).sort();
  const files = names.map(name => join(dir, name));
  const signatures = await Promise.all(files.map(async file => {
    const s = await stat(file, { bigint: true });
    return [file, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
  }));
  return { files, signature: signatures.join('|') };
}

function decode(row: Row): Segment {
  return decodeSegment(row.resource.bytes.toString('utf8', row.start, row.end));
}

/** One project at a time. Retain raw bytes and offsets, validate full records only when consumed. */
export class SegmentPages {
  private current: Index | undefined;

  clear(): void { this.current = undefined; }

  private async index(project: string): Promise<Index> {
    const dir = join(project, 'translations');
    const { files, signature } = await inventory(dir);
    if (this.current?.signature === signature) return this.current;
    const index: Index = { signature, rows: [], byId: new Map(), files: new Set(), counts: {} };
    for (const file of files) {
      const bytes = await readFile(file);
      const resource: Resource = { bytes, file, rows: [] };
      for (let start = 0; start < bytes.length;) {
        const next = bytes.indexOf(10, start);
        const end = next < 0 ? bytes.length : next;
        const line = bytes.toString('utf8', start, end);
        if (line.trim()) {
          const value: unknown = JSON.parse(line);
          if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string'
            || !('status' in value) || index.byId.has(value.id)) throw new Error('Invalid or duplicate segment');
          const status = SegmentStatusSchema.parse(value.status);
          if ('context' in value && value.context && typeof value.context === 'object'
            && 'file' in value.context && typeof value.context.file === 'string') index.files.add(value.context.file);
          const row = { resource, start, end, status };
          index.rows.push(row);
          resource.rows.push(row);
          index.byId.set(value.id, row);
          index.counts[status] = (index.counts[status] ?? 0) + 1;
        }
        start = end + 1;
      }
    }
    if (signature !== (await inventory(dir)).signature) throw Object.assign(new Error('Project changed'), { code: 'EDIT_CONFLICT' });
    this.current = index;
    return index;
  }

  async page(project: string, offset: number, limit: number, status?: SegmentStatus) {
    const index = await this.index(project);
    const rows = status ? index.rows.filter(r => r.status === status) : index.rows;
    return { files: [...index.files].sort(), counts: { ...index.counts }, total: rows.length, segments: rows.slice(offset, offset + limit).map(decode) };
  }

  async edit(project: string, id: string, change: (s: Segment) => Segment) {
    const index = await this.index(project);
    const row = index.byId.get(id);
    if (!row) throw new Error('Segment not found');
    const next = SegmentSchema.parse(change(decode(row)));
    const resource = row.resource;
    const replacement = Buffer.from(JSON.stringify(next));
    const result = Buffer.concat([resource.bytes.subarray(0, row.start), replacement, resource.bytes.subarray(row.end)]);
    const dir = join(project, 'translations');
    if (index.signature !== (await inventory(dir)).signature) throw Object.assign(new Error('Project changed'), { code: 'EDIT_CONFLICT' });
    await atomicReplace(resource.file, result);
    this.clear();
    const delta = result.length - resource.bytes.length;
    for (const r of resource.rows) {
      if (r.start > row.start) { r.start += delta; r.end += delta; }
    }
    row.end += delta;
    resource.bytes = result;
    if (row.status !== next.status) {
      const rest = (index.counts[row.status] ?? 1) - 1;
      if (rest) index.counts[row.status] = rest;
      else delete index.counts[row.status];
      index.counts[next.status] = (index.counts[next.status] ?? 0) + 1;
      row.status = next.status;
    }
    index.signature = (await inventory(dir)).signature;
    this.current = index;
    return next;
  }
}

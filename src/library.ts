import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, isAbsolute, parse, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import type { CatalogArtwork } from './catalog.ts';
import type { Artwork } from './met.ts';

export const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;

export class LibraryError extends Error {}

function checked(path: string, missing = false): string {
  if (!isAbsolute(path)) throw new LibraryError('Library path must be absolute');
  const root = parse(path).root;
  const parts = path.slice(root.length).split(sep).filter(Boolean);
  if (parts.some(p => ['bins', '..', '.'].includes(p.toLowerCase()))) throw new LibraryError('Protected path or traversal');
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = join(current, part);
    try {
      const info = lstatSync(current);
      if (info.isSymbolicLink()) throw new LibraryError('Symbolic links are not allowed');
      if (i < parts.length - 1 && !info.isDirectory()) throw new LibraryError('Invalid parent directory');
    } catch (error) {
      if (missing && i === parts.length - 1 && (error as NodeJS.ErrnoException).code === 'ENOENT') return current;
      throw error;
    }
  }
  return current;
}
function directory(path: string) {
  const checkedPath = checked(path, true);
  try { mkdirSync(checkedPath, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  if (!lstatSync(checked(checkedPath)).isDirectory()) throw new LibraryError('Expected directory');
  return checkedPath;
}
function readOriginal(path: string, digest: string) {
  const fd = openSync(checked(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size < 1 || info.size > MAX_BYTES) throw new LibraryError('Invalid original file');
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) throw new LibraryError('Original changed during read');
      offset += count;
    }
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new LibraryError('Original hash mismatch');
    return bytes;
  } finally { closeSync(fd); }
}

export async function validateImage(bytes: Buffer) {
  if (!bytes.length || bytes.length > MAX_BYTES) throw new LibraryError('Image must be between 1 byte and 20 MiB');
  try {
    const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'warning' });
    const metadata = await image.metadata();
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_PIXELS ||
      !['jpeg', 'png'].includes(metadata.format ?? '') || (metadata.pages ?? 1) !== 1) throw new Error('Unsupported image');
    await image.stats(); // Decode pixels, not merely inspect headers.
    return { width: metadata.width, height: metadata.height, format: (metadata.format === 'png' ? 'PNG' : 'JPEG') as 'PNG' | 'JPEG' };
  } catch { throw new LibraryError('Invalid, damaged or unsupported PNG/JPEG image'); }
}

type ImportMetadata = { title: string; artist: string; source: 'personal' | 'generated' | 'met'; license: string };

export class Library {
  private readonly db: DatabaseSync;
  private readonly originals: string;
  constructor(root: string) {
    const folder = directory(root);
    this.originals = directory(join(folder, 'originals'));
    const path = checked(join(folder, 'catalog.sqlite3'), true);
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      try {
        if (!lstatSync(checked(path + suffix)).isFile()) throw new LibraryError('Invalid catalog file');
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;
        CREATE TABLE IF NOT EXISTS artwork (id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL,
        source TEXT NOT NULL, license TEXT NOT NULL, format TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS met_imports (object_id INTEGER PRIMARY KEY,
        artwork_id TEXT NOT NULL REFERENCES artwork(id), source_url TEXT NOT NULL, object_date TEXT NOT NULL);`);
    } catch (error) { this.db.close(); throw error; }
  }
  list(): CatalogArtwork[] {
    return this.db.prepare('SELECT * FROM artwork ORDER BY title, id').all() as CatalogArtwork[];
  }
  get(id: string): CatalogArtwork | null {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new LibraryError('Invalid artwork ID');
    return (this.db.prepare('SELECT * FROM artwork WHERE id = ?').get(id) as CatalogArtwork | undefined) ?? null;
  }
  metIds(): number[] {
    return this.db.prepare('SELECT object_id FROM met_imports ORDER BY object_id').all().map(row => Number(row.object_id));
  }
  original(id: string) {
    const a = this.get(id);
    if (!a) return null;
    if (!['PNG', 'JPEG'].includes(a.format)) throw new LibraryError('Invalid catalog format');
    return { artwork: a, bytes: readOriginal(join(this.originals, id + (a.format === 'PNG' ? '.png' : '.jpg')), id) };
  }
  async add(bytes: Buffer, metadata: ImportMetadata, met?: Artwork): Promise<CatalogArtwork> {
    const title = metadata.title.trim();
    if (!title || title.length > 500 || metadata.artist.length > 500 || metadata.license.length > 500 ||
      !['personal', 'generated', 'met'].includes(metadata.source) || (metadata.source === 'met') !== Boolean(met)) throw new LibraryError('Invalid artwork metadata');
    if (met && (met.license !== 'CC0' || metadata.license !== 'CC0' || !Number.isSafeInteger(met.objectId) || met.objectId < 1)) throw new LibraryError('Invalid museum provenance');
    const { format, width, height } = await validateImage(bytes);
    const id = createHash('sha256').update(bytes).digest('hex');
    const destination = checked(join(this.originals, id + (format === 'PNG' ? '.png' : '.jpg')), true);
    this.db.exec('BEGIN IMMEDIATE');
    let created = false;
    try {
      if (met) {
        const saved = this.db.prepare('SELECT artwork_id FROM met_imports WHERE object_id = ?').get(met.objectId);
        if (saved) {
          const existing = this.get(String(saved.artwork_id));
          if (!existing) throw new LibraryError('Museum provenance points to missing artwork');
          this.original(existing.id);
          this.db.exec('COMMIT');
          return existing;
        }
      }
      try { readOriginal(destination, id); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const temp = checked(join(this.originals, randomUUID() + '.tmp'), true);
        try {
          writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
          linkSync(temp, destination); // Atomically publish without overwriting any original.
          created = true;
        } finally { try { unlinkSync(temp); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; } }
      }
      this.db.prepare('INSERT OR IGNORE INTO artwork VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, title, metadata.artist.trim(), metadata.source, metadata.license.trim() || 'unknown', format, width, height);
      if (met) this.db.prepare('INSERT INTO met_imports VALUES (?, ?, ?, ?)').run(met.objectId, id, met.sourceUrl, met.date);
      const result = this.get(id)!;
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      if (created) unlinkSync(destination);
      throw error;
    }
  }
  close() { this.db.close(); }
}

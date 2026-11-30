/** Read-only compatibility with the original Python artwork catalog. */
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute, join, parse, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MAX_BYTES = 20 * 1024 * 1024;
export type CatalogArtwork = {
  id: string; title: string; artist: string; source: string; license: string;
  format: 'PNG' | 'JPEG'; width: number; height: number;
};
export type MetProvenance = { object_id: number; artwork_id: string; source_url: string; object_date: string };

// Check each ancestor before proceeding, without traversing symlinks or protected paths.
function safePath(path: string, allowMissingLeaf = false): string {
  if (!isAbsolute(path)) throw new Error('Library path must be absolute');
  const root = parse(path).root;
  const parts = path.slice(root.length).split(sep).filter(Boolean);
  if (parts.some(part => ['bins', '..', '.'].includes(part.toLowerCase()))) {
    throw new Error('Protected path or traversal');
  }
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = join(current, part);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error('Symbolic links are not allowed');
      if (i < parts.length - 1 && !stat.isDirectory()) throw new Error('Invalid directory');
    } catch (err) {
      if (allowMissingLeaf && i === parts.length - 1 && (err as NodeJS.ErrnoException).code === 'ENOENT') return current;
      throw err;
    }
  }
  return current;
}
function validId(id: string): boolean {
  return /^[0-9a-f]{64}$/.test(id);
}
function asArtwork(row: Record<string, unknown>): CatalogArtwork {
  if (typeof row.id !== 'string' || !validId(row.id) ||
    !['PNG', 'JPEG'].includes(String(row.format)) ||
    !['title', 'artist', 'source', 'license'].every(key => typeof row[key] === 'string') ||
    typeof row.width !== 'number' || typeof row.height !== 'number' ||
    !Number.isSafeInteger(row.width) || !Number.isSafeInteger(row.height) ||
    row.width <= 0 || row.height <= 0) throw new Error('Invalid artwork catalog record');
  return row as CatalogArtwork;
}

export class ReadOnlyCatalog {
  private readonly db: DatabaseSync;
  private readonly root: string;
  constructor(root: string) {
    this.root = safePath(root);
    if (!lstatSync(this.root).isDirectory()) throw new Error('Library is not a directory');
    const dbPath = safePath(join(this.root, 'catalog.sqlite3'));
    if (!lstatSync(dbPath).isFile()) throw new Error('Catalog is not a regular file');
    // Only inspect a stopped, consistent copy; never open a database with active sidecars.
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = safePath(dbPath + suffix, true);
      try {
        lstatSync(sidecar);
        throw new Error('Catalog has SQLite sidecars; use a clean snapshot');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    this.db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      this.db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF');
      this.db.prepare('SELECT id, title, artist, source, license, format, width, height FROM artwork LIMIT 0').all();
    } catch (err) { this.db.close(); throw err; }
  }

  list(): CatalogArtwork[] {
    return this.db.prepare('SELECT id, title, artist, source, license, format, width, height FROM artwork ORDER BY title, id').all().map(asArtwork);
  }

  get(id: string): CatalogArtwork | null {
    if (!validId(id)) throw new Error('Invalid artwork identifier');
    const row = this.db.prepare('SELECT id, title, artist, source, license, format, width, height FROM artwork WHERE id = ?').get(id);
    return row ? asArtwork(row) : null;
  }

  provenance(): MetProvenance[] {
    const exists = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'met_imports'").get();
    if (!exists) return [];
    return this.db.prepare('SELECT object_id, artwork_id, source_url, object_date FROM met_imports ORDER BY object_id').all() as MetProvenance[];
  }

  original(id: string): Buffer {
    const artwork = this.get(id);
    if (!artwork) throw new Error('Artwork not found');
    const path = safePath(join(this.root, 'originals', id + (artwork.format === 'PNG' ? '.png' : '.jpg')));
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_BYTES) throw new Error('Invalid original file');
      const data = readFileSync(fd);
      if (data.length > MAX_BYTES || createHash('sha256').update(data).digest('hex') !== id) {
        throw new Error('Original hash mismatch');
      }
      return data;
    } finally { closeSync(fd); }
  }

  close(): void { this.db.close(); }
}

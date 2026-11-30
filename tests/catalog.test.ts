import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ReadOnlyCatalog } from '../src/catalog.ts';

// Synthetic one-pixel PNG. No household data.
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2sAAAAASUVORK5CYII=', 'base64');
const id = createHash('sha256').update(bytes).digest('hex');
function fixture(t: { after: (fn: () => void) => void }, provenance = true) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'frame-art-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'originals'));
  const original = join(root, 'originals', id + '.png');
  writeFileSync(original, bytes);
  const path = join(root, 'catalog.sqlite3');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE artwork (id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, source TEXT NOT NULL, license TEXT NOT NULL, format TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL)');
  db.prepare('INSERT INTO artwork VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, 'Synthetic artwork', 'Test artist', 'met', 'CC0', 'PNG', 1, 1);
  if (provenance) {
    db.exec('CREATE TABLE met_imports (object_id INTEGER PRIMARY KEY, artwork_id TEXT NOT NULL REFERENCES artwork(id), source_url TEXT NOT NULL, object_date TEXT NOT NULL)');
    db.prepare('INSERT INTO met_imports VALUES (?, ?, ?, ?)').run(1, id, 'https://www.metmuseum.org/art/collection/search/1', '1900');
  }
  db.close();
  return { root, path, original };
}
test('read legacy catalog and provenance without changing database or original', t => {
  const f = fixture(t);
  const before = readFileSync(f.path);
  const catalog = new ReadOnlyCatalog(f.root);
  try {
    assert.equal(catalog.list().length, 1);
    assert.equal(catalog.get(id)?.title, 'Synthetic artwork');
    assert.equal(catalog.get('0'.repeat(64)), null);
    assert.equal(catalog.provenance()[0].artwork_id, id);
    assert.deepEqual(catalog.original(id), bytes);
  } finally { catalog.close(); }
  assert.deepEqual(readFileSync(f.path), before);
  assert.deepEqual(readFileSync(f.original), bytes);
});
test('legacy catalog without museum table remains readable', t => {
  const f = fixture(t, false);
  const catalog = new ReadOnlyCatalog(f.root);
  try { assert.deepEqual(catalog.provenance(), []); } finally { catalog.close(); }
});
test('reject traversal, protected paths and symlinked library', t => {
  const f = fixture(t);
  assert.throws(() => new ReadOnlyCatalog(f.root + '/bins/catalog'), /Protected/);
  assert.throws(() => new ReadOnlyCatalog(f.root + '/../other'), /Protected/);
  const link = join(f.root, 'alias');
  symlinkSync(f.root, link, 'dir');
  assert.throws(() => new ReadOnlyCatalog(link), /Symbolic/);
});
test('reject SQLite sidecars and missing catalog', t => {
  const f = fixture(t);
  assert.throws(() => new ReadOnlyCatalog(join(f.root, 'originals')));
  writeFileSync(f.path + '-wal', '');
  assert.throws(() => new ReadOnlyCatalog(f.root), /sidecars/);
});
test('reject invalid ID, tampered original and symlinked original', t => {
  const f = fixture(t);
  const catalog = new ReadOnlyCatalog(f.root);
  try {
    assert.throws(() => catalog.original('../art'), /Invalid artwork identifier/);
    writeFileSync(f.original, 'tampered');
    assert.throws(() => catalog.original(id), /hash mismatch/);
    rmSync(f.original);
    symlinkSync(f.path, f.original);
    assert.throws(() => catalog.original(id), /Symbolic/);
  } finally { catalog.close(); }
});

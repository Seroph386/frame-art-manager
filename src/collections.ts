import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export class CollectionError extends Error {}
export type CollectionSummary = { id: string; name: string; description: string; artworkCount: number; readyCount: number };
export type CollectionMember = { artworkId: string; approvedCount: number };
export type CollectionDetail = CollectionSummary & { members: CollectionMember[] };
export const COLLECTION_SCHEMA = `
  CREATE TABLE IF NOT EXISTS collections (
    id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, description TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS collection_members (
    collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    artwork_id TEXT NOT NULL REFERENCES artwork(id),
    PRIMARY KEY (collection_id, artwork_id)
  );
  CREATE INDEX IF NOT EXISTS collection_members_artwork ON collection_members(artwork_id);
  CREATE INDEX IF NOT EXISTS derivatives_artwork_approved ON derivatives(artwork_id, approved);
`;
const GROUP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ART_ID = /^[0-9a-f]{64}$/;
const SUMMARY = `SELECT c.id, c.name, c.description, COUNT(m.artwork_id) AS artworkCount,
  COALESCE(SUM(CASE WHEN EXISTS (SELECT 1 FROM derivatives d WHERE d.artwork_id=m.artwork_id AND d.approved=1) THEN 1 ELSE 0 END),0) AS readyCount
  FROM collections c LEFT JOIN collection_members m ON c.id=m.collection_id`;
function fields(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CollectionError('Invalid collection details');
  const data = input as Record<string,unknown>;
  if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 100 ||
      (data.description !== undefined && (typeof data.description !== 'string' || data.description.length > 1000))) throw new CollectionError('Enter a collection name (1–100 characters) and optional description (up to 1000 characters)');
  return { name: data.name.trim(), description: typeof data.description === 'string' ? data.description.trim() : '' };
}
function idList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 5000 || value.some(id=>typeof id !== 'string' || !ART_ID.test(id))) throw new CollectionError('Invalid artwork membership list');
  return [...new Set(value as string[])];
}

export class Collections {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db=db; }
  list(): CollectionSummary[] {
    return this.db.prepare(SUMMARY+' GROUP BY c.id ORDER BY c.name COLLATE NOCASE, c.id').all() as CollectionSummary[];
  }
  get(id: string): CollectionDetail {
    if (!GROUP_ID.test(id)) throw new CollectionError('Invalid collection ID');
    const summary = this.db.prepare(SUMMARY+' WHERE c.id=? GROUP BY c.id').get(id) as CollectionSummary | undefined;
    if (!summary) throw new CollectionError('Collection not found');
    const members = this.db.prepare(`SELECT m.artwork_id AS artworkId,
      (SELECT COUNT(*) FROM derivatives d WHERE d.artwork_id=m.artwork_id AND d.approved=1) AS approvedCount
      FROM collection_members m WHERE m.collection_id=? ORDER BY m.artwork_id`).all(id) as CollectionMember[];
    return {...summary,members};
  }
  private ensureUnique(name: string, id?: string) {
    const existing = this.db.prepare('SELECT id FROM collections WHERE name=? COLLATE NOCASE').get(name);
    if (existing && existing.id!==id) throw new CollectionError('A collection with this name already exists');
  }
  create(input: unknown): CollectionDetail {
    const {name,description}=fields(input);
    this.ensureUnique(name);
    const id=randomUUID();
    this.db.prepare('INSERT INTO collections(id,name,description) VALUES(?,?,?)').run(id,name,description);
    return this.get(id);
  }
  update(id: string, input: unknown): CollectionDetail {
    this.get(id);
    const {name,description}=fields(input);
    this.ensureUnique(name,id);
    this.db.prepare('UPDATE collections SET name=?,description=? WHERE id=?').run(name,description,id);
    return this.get(id);
  }
  remove(id: string): {deleted:true} {
    this.get(id);
    this.db.prepare('DELETE FROM collections WHERE id=?').run(id);
    return {deleted:true};
  }
  changeMembers(id: string, input: unknown): CollectionDetail {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CollectionError('Invalid membership changes');
    const data=input as Record<string,unknown>;
    const add=idList(data.add), remove=idList(data.remove);
    const removals=new Set(remove);
    if (add.some(art=>removals.has(art))) throw new CollectionError('Cannot add and remove the same artwork');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.get(id);
      const exists=this.db.prepare('SELECT id FROM artwork WHERE id=?');
      for(const art of [...add,...remove]) if(!exists.get(art)) throw new CollectionError('Artwork not found');
      const insert=this.db.prepare('INSERT OR IGNORE INTO collection_members(collection_id,artwork_id) VALUES(?,?)');
      const del=this.db.prepare('DELETE FROM collection_members WHERE collection_id=? AND artwork_id=?');
      for(const art of remove) del.run(id,art);
      for(const art of add) insert.run(id,art);
      const result=this.get(id);
      this.db.exec('COMMIT');
      return result;
    } catch(error) {this.db.exec('ROLLBACK');throw error;}
  }
  approvedRows(id: string): Record<string,unknown>[] {
    this.get(id);
    return this.db.prepare(`SELECT d.* FROM derivatives d JOIN collection_members m ON d.artwork_id=m.artwork_id
      WHERE m.collection_id=? AND d.approved=1 ORDER BY d.artwork_id,d.id`).all(id);
  }
}

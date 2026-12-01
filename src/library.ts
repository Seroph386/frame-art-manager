import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, isAbsolute, parse, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import type { CatalogArtwork } from './catalog.ts';
import { validProviderLicense, validProviderId, type ProviderArtwork as Artwork } from './providers.ts';
import { ProviderGateway, PROVIDER_SCHEMA, type Policy } from './provider-gateway.ts';
import { Collections, COLLECTION_SCHEMA } from './collections.ts';
import { AssetTokens } from './asset-tokens.ts';
import { prepareImage, parseRecipe, PreparationError, PRESETS, TARGET_BYTES, type Derivative, type Preview } from './preparation.ts';

export const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;

export class LibraryError extends Error {}

export function checked(path: string, missing = false): string {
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

type ImportMetadata = { title: string; artist: string; source: string; license: string };

export class Library {
  readonly root: string;
  private readonly db: DatabaseSync;
  private readonly originals: string;
  private readonly prepared: string;
  private preparing = false;
  readonly collections: Collections;
  readonly assetTokens: AssetTokens;
  readonly provider: ProviderGateway;
  private readonly cacheDb: DatabaseSync;
  constructor(root: string) {
    const folder = directory(root);
    this.root = folder;
    this.originals = directory(join(folder, 'originals'));
    this.prepared = directory(join(folder, 'prepared'));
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
        artwork_id TEXT NOT NULL REFERENCES artwork(id), source_url TEXT NOT NULL, object_date TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS derivatives (id TEXT PRIMARY KEY, artwork_id TEXT NOT NULL REFERENCES artwork(id),
        sha256 TEXT NOT NULL, details TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1)));`);
      this.db.exec(COLLECTION_SCHEMA);
      this.collections = new Collections(this.db);
      this.assetTokens = new AssetTokens(this.db);
      this.db.exec('CREATE INDEX IF NOT EXISTS derivatives_approved_id ON derivatives(approved,id)');
      this.db.exec(PROVIDER_SCHEMA);
      this.db.exec(`CREATE TABLE IF NOT EXISTS provider_imports (provider_id TEXT NOT NULL, object_id TEXT NOT NULL, artwork_id TEXT NOT NULL REFERENCES artwork(id), source_url TEXT NOT NULL, object_date TEXT NOT NULL, license TEXT NOT NULL, PRIMARY KEY(provider_id,object_id));
        INSERT OR IGNORE INTO provider_imports SELECT 'met',CAST(object_id AS TEXT),artwork_id,source_url,object_date,'CC0' FROM met_imports;`);
      const cachePath = checked(join(folder, 'provider-cache.sqlite3'), true);
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        try { if (!lstatSync(checked(cachePath + suffix)).isFile()) throw new LibraryError('Invalid cache file'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
      this.cacheDb = new DatabaseSync(cachePath);
      try {
        this.cacheDb.exec('PRAGMA trusted_schema=OFF; PRAGMA auto_vacuum=FULL;');
        this.provider = new ProviderGateway(this.db, undefined, undefined, this.cacheDb);
      } catch (error) { this.cacheDb.close(); throw error; }
    } catch (error) { this.db.close(); throw error; }
  }
  createProviderGateway(policy:Policy,credential?:()=>string|null,credentialSource?:()=> 'external'|'stored'|'none'){return new ProviderGateway(this.db,policy,undefined,this.cacheDb,credential,credentialSource);}
  providerImports(){return this.db.prepare('SELECT provider_id,object_id,artwork_id,source_url,object_date,license FROM provider_imports ORDER BY provider_id,object_id').all() as {provider_id:string;object_id:string;artwork_id:string;source_url:string;object_date:string;license:string}[];}
  savedProviderOriginal(provider:string,id:number|string){
    const row=this.db.prepare('SELECT artwork_id FROM provider_imports WHERE provider_id=? AND object_id=?').get(provider,String(id));
    return row?this.original(String(row.artwork_id)):null;
  }
  savedProvider(provider:string,id:number|string):CatalogArtwork|null {
    return this.savedProviderOriginal(provider,id)?.artwork??null;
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
  savedMet(id: number): CatalogArtwork | null {
    const row = this.db.prepare('SELECT artwork_id FROM met_imports WHERE object_id=?').get(id);
    if (!row) return null;
    return this.original(String(row.artwork_id))?.artwork ?? null;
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
      (met ? !/^[a-z][a-z0-9-]{0,39}$/.test(metadata.source)||['personal','generated'].includes(metadata.source) : !['personal','generated'].includes(metadata.source))) throw new LibraryError('Invalid artwork metadata');
    if (met && (!validProviderLicense(metadata.source,met.license) || metadata.license !== met.license || !validProviderId(metadata.source,met.objectId))) throw new LibraryError('Invalid museum provenance');
    const { format, width, height } = await validateImage(bytes);
    const id = createHash('sha256').update(bytes).digest('hex');
    const destination = checked(join(this.originals, id + (format === 'PNG' ? '.png' : '.jpg')), true);
    this.db.exec('BEGIN IMMEDIATE');
    let created = false;
    try {
      if (met) {
        const saved = this.db.prepare('SELECT artwork_id FROM provider_imports WHERE provider_id=? AND object_id=?').get(metadata.source,String(met.objectId));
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
      if (met) {
        this.db.prepare('INSERT INTO provider_imports VALUES (?,?,?,?,?,?)').run(metadata.source,String(met.objectId),id,met.sourceUrl,met.date,met.license);
        if(metadata.source==='met')this.db.prepare('INSERT INTO met_imports VALUES (?, ?, ?, ?)').run(met.objectId,id,met.sourceUrl,met.date);
      }
      const result = this.get(id)!;
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      if (created) unlinkSync(destination);
      throw error;
    }
  }
  private derivativeRow(row: Record<string, unknown>): Derivative {
    const details = JSON.parse(String(row.details)) as Omit<Derivative, 'approved'>;
    if (!/^[0-9a-f]{64}$/.test(String(row.id)) || !/^[0-9a-f]{64}$/.test(String(row.sha256)) ||
      details.id !== row.id || details.artworkId !== row.artwork_id || details.sha256 !== row.sha256) throw new LibraryError('Invalid derivative record');
    return { ...details, recipe: parseRecipe(details.recipe), approved: row.approved === 1 };
  }
  derivatives(artworkId: string): Derivative[] {
    if (!this.get(artworkId)) throw new LibraryError('Artwork not found');
    return this.db.prepare('SELECT * FROM derivatives WHERE artwork_id = ? ORDER BY rowid DESC').all(artworkId).map(row => this.derivativeRow(row));
  }
  derivative(id: string): Derivative | null {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new LibraryError('Invalid derivative ID');
    const row = this.db.prepare('SELECT * FROM derivatives WHERE id = ?').get(id);
    return row ? this.derivativeRow(row) : null;
  }
  preparedImage(id: string) {
    const item = this.derivative(id);
    if (!item) return null;
    return { item, bytes: readOriginal(join(this.prepared, id + '.jpg'), item.sha256) };
  }
  async preview(artworkId: string, input: unknown): Promise<{ details: Preview; bytes: Buffer }> {
    if (this.preparing) throw new PreparationError('Another image is being prepared; try again shortly');
    this.preparing = true;
    try {
      const original = this.original(artworkId);
      if (!original) throw new LibraryError('Artwork not found');
      const result = await prepareImage(original.bytes, input);
      const sha256 = createHash('sha256').update(result.bytes).digest('hex');
      const details: Preview = { artworkId, sha256, recipe: result.recipe,
        quality: result.quality, bytes: result.bytes.length, width: result.recipe.width, height: result.recipe.height,
        imageWidth: result.geometry.imageWidth, imageHeight: result.geometry.imageHeight,
        sourceWidth: result.sourceWidth, sourceHeight: result.sourceHeight, profileVersion: 2,
        crop: result.geometry.crop, upscaled: result.geometry.upscaled };
      return { details, bytes: result.bytes };
    } finally { this.preparing = false; }
  }
  async prepare(artworkId: string, input: unknown, expectedSha256: unknown): Promise<Derivative> {
      if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)) throw new PreparationError('Generate and review a preview before saving');
      const result = await this.preview(artworkId, input);
      const sha256 = result.details.sha256;
      if (sha256 !== expectedSha256) throw new PreparationError('Preview has changed; generate a new preview before saving');
      const id = createHash('sha256').update(JSON.stringify([artworkId, 2, result.details.recipe, sha256])).digest('hex');
      const existing = this.derivative(id);
      if (existing) {
        this.preparedImage(id);
        return existing;
      }
      const details: Omit<Derivative, 'approved'> = { ...result.details, id, createdAt: new Date().toISOString() };
      const destination = checked(join(this.prepared, id + '.jpg'), true);
      this.db.exec('BEGIN IMMEDIATE');
      let created = false;
      try {
        try { readOriginal(destination, sha256); }
        catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
          const temp = checked(join(this.prepared, randomUUID() + '.tmp'), true);
          try {
            writeFileSync(temp, result.bytes, { flag: 'wx', mode: 0o600 });
            linkSync(temp, destination);
            created = true;
          } finally { try { unlinkSync(temp); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; } }
        }
        this.db.prepare('INSERT INTO derivatives (id, artwork_id, sha256, details, approved) VALUES (?, ?, ?, ?, 0)').run(id, artworkId, sha256, JSON.stringify(details));
        this.db.exec('COMMIT');
        return { ...details, approved: false };
      } catch (err) {
        this.db.exec('ROLLBACK');
        if (created) unlinkSync(destination);
        throw err;
      }
  }
  approve(id: string, approved: boolean): Derivative {
    if (typeof approved !== 'boolean') throw new PreparationError('Approval must be explicit');
    const image = this.preparedImage(id);
    if (!image) throw new LibraryError('Derivative not found');
    this.db.prepare('UPDATE derivatives SET approved = ? WHERE id = ?').run(approved ? 1 : 0, id);
    return { ...image.item, approved };
  }
  deleteDraft(id: string): { deleted: true; cleanupWarning?: string } {
    const item = this.derivative(id);
    if (!item) throw new LibraryError('Derivative not found');
    if (item.approved) throw new PreparationError('Revoke approval before deleting this version');
    const path = checked(join(this.prepared, id + '.jpg'));
    readOriginal(path, item.sha256);
    const tombstone = checked(join(this.prepared, randomUUID() + '.deleted'), true);
    this.db.exec('BEGIN IMMEDIATE');
    let moved = false;
    try {
      const removed = this.db.prepare('DELETE FROM derivatives WHERE id = ? AND approved = 0').run(id);
      if (removed.changes !== 1) throw new LibraryError('Draft is no longer available for deletion');
      renameSync(path, tombstone);
      moved = true;
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      if (moved) renameSync(tombstone, path);
      throw error;
    }
    try { unlinkSync(tombstone); }
    catch { return { deleted: true, cleanupWarning: 'Draft removed from the catalog, but its temporary cleanup file remains on disk.' }; }
    return { deleted: true };
  }
  collectionAssets(id: string): Derivative[] {
    return this.collections.approvedRows(id).map(row => this.derivativeRow(row));
  }
  // Public asset metadata deliberately excludes original paths, recipes and draft records.
  private assetMetadata(row:Record<string,unknown>){
    const d=this.derivativeRow(row);
    if(!d.approved||!Number.isSafeInteger(d.bytes)||d.bytes<1||d.bytes>TARGET_BYTES||d.width!==d.recipe.width||d.height!==d.recipe.height)throw new LibraryError('Invalid approved asset record');
    const a=this.get(d.artworkId);
    if(!a)throw new LibraryError('Missing asset artwork');
    return {id:d.id,artworkId:d.artworkId,title:a.title,artist:a.artist,source:a.source,license:a.license,
      sha256:d.sha256,bytes:d.bytes,width:d.width,height:d.height,mediaType:'image/jpeg',approved:true,
      profileVersion:d.profileVersion,profile:PRESETS.find(p=>p.width===d.width&&p.height===d.height)?.id??'custom',
      createdAt:d.createdAt,downloadPath:'/api/v1/assets/'+d.id+'/image',thumbnailPath:'/api/v1/assets/'+d.id+'/thumbnail'};
  }
  approvedAsset(id:string){
    if(!/^[0-9a-f]{64}$/.test(id))return null;
    const row=this.db.prepare('SELECT * FROM derivatives WHERE id=? AND approved=1').get(id);
    return row?this.assetMetadata(row):null;
  }
  approvedImage(id:string){
    const asset=this.approvedAsset(id);
    if(!asset)return null;
    const bytes=readOriginal(join(this.prepared,id+'.jpg'),asset.sha256);
    if(bytes.length!==asset.bytes)throw new LibraryError('Asset size mismatch');
    return {asset,bytes};
  }
  approvedAssets(options:{after:string;limit:number;collection?:string;width?:number;height?:number;profile?:string}){
    const args:(string|number)[]=[options.after];
    let sql='SELECT d.* FROM derivatives d WHERE d.approved=1 AND d.id>?';
    if(options.collection){sql+=' AND EXISTS (SELECT 1 FROM collection_members m WHERE m.artwork_id=d.artwork_id AND m.collection_id=?)';args.push(options.collection);}
    if(options.width!==undefined){sql+=" AND json_extract(d.details,'$.width')=?";args.push(options.width);}
    if(options.height!==undefined){sql+=" AND json_extract(d.details,'$.height')=?";args.push(options.height);}
    if(options.profile==='custom'){
      for(const p of PRESETS){sql+=" AND NOT (json_extract(d.details,'$.width')=? AND json_extract(d.details,'$.height')=?)";args.push(p.width,p.height);}
    }
    const rows=this.db.prepare(sql+' ORDER BY d.id LIMIT ?').all(...args,options.limit+1);
    const items=rows.slice(0,options.limit).map(row=>this.assetMetadata(row));
    return {items,nextCursor:rows.length>options.limit?items[items.length-1].id:null};
  }
  approvedCollections(after:string,limit:number){
    const rows=this.db.prepare(`SELECT c.id,c.name,c.description,COUNT(DISTINCT m.artwork_id) AS artworkCount,COUNT(d.id) AS assetCount
      FROM collections c JOIN collection_members m ON m.collection_id=c.id JOIN derivatives d ON d.artwork_id=m.artwork_id AND d.approved=1
      WHERE c.id>? GROUP BY c.id ORDER BY c.id LIMIT ?`).all(after,limit+1);
    const items=rows.slice(0,limit).map(row=>({id:String(row.id),name:String(row.name),description:String(row.description),artworkCount:Number(row.artworkCount),assetCount:Number(row.assetCount)}));
    return {items,nextCursor:rows.length>limit?items[items.length-1].id:null};
  }
  close() { this.cacheDb.close(); this.db.close(); }
}

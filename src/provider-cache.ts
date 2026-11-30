import type { DatabaseSync } from 'node:sqlite';

const MIB=1024*1024;
export const DEFAULT_CACHE_MIB=512;
export const MAX_CACHE_MIB=2048;
const MAX_ENTRIES=4096;
export const CACHE_SCHEMA=`
 CREATE TABLE IF NOT EXISTS cache_preferences(provider_id TEXT PRIMARY KEY, limit_mib INTEGER NOT NULL CHECK(limit_mib BETWEEN 0 AND 2048));
 CREATE TABLE IF NOT EXISTS cached_responses(provider_id TEXT NOT NULL, key TEXT NOT NULL, bytes BLOB NOT NULL, expires INTEGER NOT NULL, touched INTEGER NOT NULL, PRIMARY KEY(provider_id,key));
 CREATE INDEX IF NOT EXISTS cache_expiry ON cached_responses(provider_id,expires);
 CREATE INDEX IF NOT EXISTS cache_lru ON cached_responses(provider_id,touched,key);
`;
export class ProviderCache {
  private readonly db:DatabaseSync;
  private readonly id:string;
  constructor(db:DatabaseSync,id:string){
    this.db=db;this.id=id;
    db.exec(CACHE_SCHEMA);
    db.prepare('INSERT OR IGNORE INTO cache_preferences(provider_id,limit_mib) VALUES(?,?)').run(id,DEFAULT_CACHE_MIB);
  }
  limitMiB(){return Number(this.db.prepare('SELECT limit_mib FROM cache_preferences WHERE provider_id=?').get(this.id)!.limit_mib);}
  private prune(now:number){this.db.prepare('DELETE FROM cached_responses WHERE provider_id=? AND expires<=?').run(this.id,now);}
  stats(now:number){
    this.prune(now);
    const row=this.db.prepare('SELECT COUNT(*) AS entries,COALESCE(SUM(length(bytes)),0) AS bytes FROM cached_responses WHERE provider_id=?').get(this.id)!;
    return {entries:Number(row.entries),bytes:Number(row.bytes),limitMiB:this.limitMiB()};
  }
  delete(key:string){this.db.prepare('DELETE FROM cached_responses WHERE provider_id=? AND key=?').run(this.id,key);}
  clear(){this.db.prepare('DELETE FROM cached_responses WHERE provider_id=?').run(this.id);}
  get(key:string,now:number):Buffer|null{
    if(this.limitMiB()===0)return null;
    const row=this.db.prepare('SELECT bytes,expires FROM cached_responses WHERE provider_id=? AND key=?').get(this.id,key);
    if(!row)return null;
    if(Number(row.expires)<=now){this.delete(key);return null;}
    this.db.prepare('UPDATE cached_responses SET touched=? WHERE provider_id=? AND key=?').run(now,this.id,key);
    return Buffer.from(row.bytes as Uint8Array);
  }
  private evict(now:number){
    const stats=this.stats(now);
    let {entries,bytes}=stats;
    if(stats.limitMiB===0){this.clear();return;}
    const limit=stats.limitMiB*MIB;
    if(entries<=MAX_ENTRIES&&bytes<=limit)return;
    const oldest=this.db.prepare('SELECT key,length(bytes) AS size FROM cached_responses WHERE provider_id=? ORDER BY touched,key').all(this.id);
    for(const row of oldest){
      if(entries<=MAX_ENTRIES&&bytes<=limit)break;
      this.delete(String(row.key));entries--;bytes-=Number(row.size);
    }
  }
  setLimit(limit:number,now:number){
    if(!Number.isInteger(limit)||limit<0||limit>MAX_CACHE_MIB)throw new Error('Cache limit must be a whole number from 0 to 2048 MiB');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('UPDATE cache_preferences SET limit_mib=? WHERE provider_id=?').run(limit,this.id);
      this.evict(now);this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  put(key:string,bytes:Buffer,expires:number,now:number){
    if(bytes.length===0||bytes.length>this.limitMiB()*MIB||expires<=now)return;
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('INSERT INTO cached_responses(provider_id,key,bytes,expires,touched) VALUES(?,?,?,?,?) ON CONFLICT(provider_id,key) DO UPDATE SET bytes=excluded.bytes,expires=excluded.expires,touched=excluded.touched').run(this.id,key,bytes,expires,now);
      this.evict(now);this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
}

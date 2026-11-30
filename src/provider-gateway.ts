import type { DatabaseSync } from 'node:sqlite';

export class ProviderError extends Error {}
export const MET_POLICY = {
  id: 'met', name: 'Metropolitan Museum of Art', authentication: 'none', rights: 'CC0 public-domain images only',
  documentation: 'https://metmuseum.github.io/#access-to-the-api', terms: 'https://www.metmuseum.org/policies/terms-and-conditions',
  reviewed: '2026-11-29', publishedLimit: '80 requests/second (metadata API guidance)',
  ceilings: { perMinute:120, perDay:1000, imagesPerMinute:30 }, minIntervalMs:500, imageIntervalMs:2000,
} as const;
export type ProviderSettings = { enabled:boolean; perMinute:number; perDay:number; imagesPerMinute:number };
export type RequestKind = 'metadata'|'preview'|'download';
export type RequestSpec = { url:string; kind:RequestKind; fresh?:boolean };
export type ProviderTransport = (spec:RequestSpec, send:()=>Promise<Buffer>)=>Promise<Buffer>;
export const PROVIDER_SCHEMA = `
 CREATE TABLE IF NOT EXISTS provider_settings (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, per_minute INTEGER NOT NULL, per_day INTEGER NOT NULL, images_per_minute INTEGER NOT NULL, cooldown_until INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, last_success INTEGER NOT NULL DEFAULT 0);
 INSERT OR IGNORE INTO provider_settings(id,enabled,per_minute,per_day,images_per_minute) VALUES('met',1,120,1000,30);
 CREATE TABLE IF NOT EXISTS provider_requests (provider_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS provider_requests_at ON provider_requests(provider_id,at);
`;
type Policy={id:string;name:string;authentication:string;rights:string;documentation:string;terms:string;reviewed:string;publishedLimit:string;ceilings:{perMinute:number;perDay:number;imagesPerMinute:number};minIntervalMs:number;imageIntervalMs:number};
type CacheEntry={bytes:Buffer;expires:number};
type Clock={now:()=>number;sleep:(ms:number)=>Promise<void>};
const systemClock:Clock={now:Date.now,sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms))};
const DAY=86_400_000, MINUTE=60_000, MAX_CACHE=64*1024*1024, MAX_QUEUE=32;
export class ProviderGateway {
  private readonly db:DatabaseSync;
  private readonly policy:Policy;
  private readonly clock:Clock;
  private cache=new Map<string,CacheEntry>();
  private cacheBytes=0;
  private cacheHits=0;
  private pending=new Map<string,Promise<Buffer>>();
  private tail:Promise<unknown>=Promise.resolve();
  private queued=0;
  private generation=0;
  constructor(db:DatabaseSync, policy:Policy=MET_POLICY, clock:Clock=systemClock){this.db=db;this.policy=policy;this.clock=clock;}
  private row(){
    return this.db.prepare('SELECT * FROM provider_settings WHERE id=?').get(this.policy.id)!;
  }
  settings():ProviderSettings{
    const r=this.row();
    return {enabled:r.enabled===1,perMinute:Number(r.per_minute),perDay:Number(r.per_day),imagesPerMinute:Number(r.images_per_minute)};
  }
  update(input:unknown){
    if(!input||typeof input!=='object'||Array.isArray(input))throw new ProviderError('Invalid provider settings');
    const s=input as Record<string,unknown>;
    const within=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=1&&v<=max;
    if(typeof s.enabled!=='boolean'||!within(s.perMinute,this.policy.ceilings.perMinute)||!within(s.perDay,this.policy.ceilings.perDay)||!within(s.imagesPerMinute,this.policy.ceilings.imagesPerMinute))throw new ProviderError('Limits must be positive integers within application ceilings');
    const prior=this.settings();
    this.db.prepare('UPDATE provider_settings SET enabled=?,per_minute=?,per_day=?,images_per_minute=? WHERE id=?').run(s.enabled?1:0,s.perMinute,s.perDay,s.imagesPerMinute,this.policy.id);
    if(prior.enabled!==s.enabled){this.generation++;this.cache.clear();this.cacheBytes=0;this.pending.clear();}
    return this.status();
  }
  resume(){
    // Explicit administrator action clears a 403 block, never an active Retry-After.
    this.db.prepare('UPDATE provider_settings SET blocked=0 WHERE id=?').run(this.policy.id);
    return this.status();
  }
  private prune(now:number){this.db.prepare('DELETE FROM provider_requests WHERE provider_id=? AND at<=?').run(this.policy.id,now-DAY);}
  private usage(now:number){
    this.prune(now);
    const r=this.db.prepare(`SELECT COUNT(*) AS daily,
      COALESCE(SUM(CASE WHEN at>? THEN 1 ELSE 0 END),0) AS minute,
      COALESCE(SUM(CASE WHEN at>? AND kind!='metadata' THEN 1 ELSE 0 END),0) AS imagesMinute,
      COALESCE(SUM(CASE WHEN kind='download' THEN 1 ELSE 0 END),0) AS downloads,
      COALESCE(SUM(CASE WHEN kind!='metadata' THEN bytes ELSE 0 END),0) AS imageBytes,
      MAX(at) AS lastRequest, MAX(CASE WHEN kind!='metadata' THEN at END) AS lastImage
      FROM provider_requests WHERE provider_id=?`).get(now-MINUTE,now-MINUTE,this.policy.id)!;
    return {daily:Number(r.daily),minute:Number(r.minute),imagesMinute:Number(r.imagesMinute),downloads:Number(r.downloads),imageBytes:Number(r.imageBytes),lastRequest:r.lastRequest===null?null:Number(r.lastRequest),lastImage:r.lastImage===null?null:Number(r.lastImage)};
  }
  status(){
    const now=this.clock.now(),r=this.row();
    return {policy:this.policy,settings:this.settings(),usage:this.usage(now),cacheHits:this.cacheHits,cacheEntries:this.cache.size,queued:this.queued,cooldownUntil:Number(r.cooldown_until),blocked:r.blocked===1,lastSuccess:Number(r.last_success)};
  }
  assertEnabled(){if(!this.settings().enabled)throw new ProviderError('Provider is disabled in Settings');}
  private check(){
    this.assertEnabled();
    const r=this.row(),now=this.clock.now();
    if(r.blocked===1)throw new ProviderError('Provider paused after HTTP 403; review access and resume in Settings');
    if(Number(r.cooldown_until)>now)throw new ProviderError('Provider is cooling down after HTTP 429');
  }
  private validate(spec:RequestSpec){
    // The initial supported policy is Met; additional providers must supply an explicit trusted endpoint policy.
    if(this.policy.id!=='met')throw new ProviderError('Unsupported provider');
    const u=new URL(spec.url);
    if(u.protocol!=='https:'||u.username||u.password||u.hash||
      (spec.kind==='metadata'?(u.host!=='collectionapi.metmuseum.org'||!u.pathname.startsWith('/public/collection/')):u.host!=='images.metmuseum.org'))throw new ProviderError('Untrusted provider URL');
  }
  private async execute(spec:RequestSpec,send:()=>Promise<Buffer>,generation:number){
    for(;;){
      if(generation!==this.generation)throw new ProviderError('Provider configuration changed; retry');
      this.check();
      const now=this.clock.now(),s=this.settings(),u=this.usage(now);
      if(u.daily>=s.perDay)throw new ProviderError('Daily provider budget exhausted (rolling 24 hours)');
      if(u.minute>=s.perMinute)throw new ProviderError('Minute provider budget exhausted; try again later');
      if(spec.kind!=='metadata'&&u.imagesMinute>=s.imagesPerMinute)throw new ProviderError('Image request budget exhausted; try again later');
      const wait=Math.max(0,(u.lastRequest===null?0:u.lastRequest+this.policy.minIntervalMs-now),spec.kind==='metadata'||u.lastImage===null?0:u.lastImage+this.policy.imageIntervalMs-now);
      if(wait>0){await this.clock.sleep(wait);continue;}
      if(spec.fresh){const key=spec.kind+':'+spec.url;const hit=this.cache.get(key);if(hit){this.cache.delete(key);this.cacheBytes-=hit.bytes.length;}}
      // Reserve before network I/O. Count failed requests too.
      const row=this.db.prepare('INSERT INTO provider_requests(provider_id,at,kind) VALUES(?,?,?)').run(this.policy.id,now,spec.kind);
      try{
        const bytes=await send();
        this.db.prepare('UPDATE provider_requests SET bytes=? WHERE rowid=?').run(bytes.length,row.lastInsertRowid);
        this.db.prepare('UPDATE provider_settings SET last_success=? WHERE id=?').run(this.clock.now(),this.policy.id);
        if(generation!==this.generation)throw new ProviderError('Provider configuration changed; retry');
        return bytes;
      }catch(error){
        const e=(error&&typeof error==='object'?error:{}) as {status?:number;retryAfter?:string};
        if(e.status===403)this.db.prepare('UPDATE provider_settings SET blocked=1 WHERE id=?').run(this.policy.id);
        if(e.status===429){
          const v=e.retryAfter??'';
          const parsed=/^\d+$/.test(v)?this.clock.now()+Number(v)*1000:Date.parse(v);
          const until=Number.isSafeInteger(parsed)?Math.max(this.clock.now()+MINUTE,parsed):this.clock.now()+MINUTE;
          this.db.prepare('UPDATE provider_settings SET cooldown_until=MAX(cooldown_until,?) WHERE id=?').run(until,this.policy.id);
        }
        throw error;
      }
    }
  }
  request:ProviderTransport=async(spec,send)=>{
    this.validate(spec);this.check();
    const key=spec.kind+':'+spec.url;
    const now=this.clock.now();
    const cacheable=!spec.fresh&&spec.kind!=='download';
    if(cacheable){
      const hit=this.cache.get(key);
      if(hit&&hit.expires>now){this.cache.delete(key);this.cache.set(key,hit);this.cacheHits++;return hit.bytes;}
      if(hit){this.cache.delete(key);this.cacheBytes-=hit.bytes.length;}
      const running=this.pending.get(key);
      if(running){this.cacheHits++;return running;}
    }
    if(this.queued>=MAX_QUEUE)throw new ProviderError('Provider request queue is full; retry shortly');
    this.queued++;
    const generation=this.generation;
    const work=this.tail.then(()=>this.execute(spec,send,generation)).then(bytes=>{
      if(cacheable&&bytes.length<=MAX_CACHE&&generation===this.generation){
        const old=this.cache.get(key);if(old)this.cacheBytes-=old.bytes.length;
        this.cache.delete(key);
        while(this.cache.size>=512||this.cacheBytes+bytes.length>MAX_CACHE){
          const first=this.cache.entries().next().value;
          if(!first)break;this.cache.delete(first[0]);this.cacheBytes-=first[1].bytes.length;
        }
        this.cache.set(key,{bytes,expires:this.clock.now()+(spec.kind==='metadata'?5*MINUTE:30*MINUTE)});
        this.cacheBytes+=bytes.length;
      }
      return bytes;
    }).finally(()=>{this.queued--;if(this.pending.get(key)===work)this.pending.delete(key);});
    this.tail=work.catch(()=>{});
    if(cacheable)this.pending.set(key,work);
    return work;
  };
}

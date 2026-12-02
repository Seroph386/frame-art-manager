import {AsyncLocalStorage} from 'node:async_hooks';
import type { DatabaseSync } from 'node:sqlite';
import { ProviderCache, MAX_CACHE_MIB } from './provider-cache.ts';

export class ProviderError extends Error {}
// Only read-only thumbnail requests participate; explicit imports are never cancelled.
const previewContext=new AsyncLocalStorage<AbortSignal>();
export function withPreviewSignal<T>(signal:AbortSignal,work:()=>Promise<T>):Promise<T>{return previewContext.run(signal,work);}
type PendingRequest={work:Promise<Buffer>;subscribers:Set<AbortSignal|undefined>};
const wanted=(subscribers:Set<AbortSignal|undefined>)=>[...subscribers].some(signal=>!signal?.aborted);
export const MET_POLICY = {
  id: 'met', name: 'Metropolitan Museum of Art', authentication: 'none', rights: 'CC0 public-domain images only',
  documentation: 'https://metmuseum.github.io/#access-to-the-api', terms: 'https://www.metmuseum.org/policies/terms-and-conditions',
  reviewed: '2026-11-30', publishedLimit: '80 requests/second (metadata API guidance)',
  ceilings: { perMinute:300, perDay:3000, imagesPerMinute:60 }, minIntervalMs:150, imageIntervalMs:1000,
} as const;
export const CHICAGO_POLICY = {
  id:'chicago',name:'Art Institute of Chicago',authentication:'none',rights:'CC0 public-domain images only',
  documentation:'https://api.artic.edu/docs/',terms:'https://www.artic.edu/terms',
  reviewed:'2026-11-30',publishedLimit:'60 requests/minute (anonymous metadata API)',
  ceilings:{perMinute:50,perDay:2000,imagesPerMinute:45},minIntervalMs:1250,imageIntervalMs:1250,
  metadataHost:'api.artic.edu',metadataPrefix:'/api/v1/artworks',imageHost:'www.artic.edu',imagePrefix:'/iiif/2/',
  contactRequired:true,
} as const;
export const CLEVELAND_POLICY = {
  id:'cleveland',name:'Cleveland Museum of Art',authentication:'none',rights:'CC0 public-domain images only',
  documentation:'https://openaccess-api.clevelandart.org/',terms:'https://www.clevelandart.org/terms-and-conditions',
  reviewed:'2026-11-30',publishedLimit:'No numeric limit published in reviewed API documentation',
  ceilings:{perMinute:60,perDay:2000,imagesPerMinute:40},minIntervalMs:1000,imageIntervalMs:1500,
  metadataHost:'openaccess-api.clevelandart.org',metadataPrefix:'/api/artworks',imageHost:'openaccess-cdn.clevelandart.org',imagePrefix:'/',
} as const;
export const SMITHSONIAN_POLICY={
  id:'smithsonian',name:'Smithsonian Open Access',authentication:'API key',rights:'CC0 media only',
  documentation:'https://edan.si.edu/openaccess/apidocs/',terms:'https://www.si.edu/openaccess/faq',
  reviewed:'2026-11-30',publishedLimit:'api.data.gov default 1000 requests/hour per key across services; service limits may differ',
  ceilings:{perMinute:40,perDay:2000,imagesPerMinute:30},minIntervalMs:1500,imageIntervalMs:2000,metadataIntervalMs:4500,
  metadataHost:'api.si.edu',metadataPrefix:'/openaccess/api/v1.0/',imageHost:'ids.si.edu',imagePrefix:'/ids/',
  keyRequired:true,
} as const;
export const WIKIMEDIA_POLICY={
  id:'wikimedia',name:'Wikimedia Commons',authentication:'none',rights:'Explicit CC0 and public-domain images only',
  documentation:'https://www.mediawiki.org/wiki/API:Imageinfo',terms:'https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_API_Usage_Guidelines',
  reviewed:'2026-11-30',publishedLimit:'200 API requests/minute for compliant identified unauthenticated clients; limits may change',
  ceilings:{perMinute:30,perDay:1000,imagesPerMinute:20},minIntervalMs:2000,imageIntervalMs:3000,
  metadataHost:'commons.wikimedia.org',metadataPrefix:'/w/api.php',imageHost:'upload.wikimedia.org',imagePrefix:'/wikipedia/commons/',
} as const;
export type ProviderSettings = { enabled:boolean; perMinute:number; perDay:number; imagesPerMinute:number };
export type RequestKind = 'metadata'|'preview'|'download';
export type RequestSpec = { url:string; kind:RequestKind; fresh?:boolean; cacheMaxAgeMs?:number; search?:boolean };
export type ProviderTransport = (spec:RequestSpec, send:()=>Promise<Buffer>)=>Promise<Buffer>;
export const PROVIDER_SCHEMA = `
 CREATE TABLE IF NOT EXISTS provider_settings (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, per_minute INTEGER NOT NULL, per_day INTEGER NOT NULL, images_per_minute INTEGER NOT NULL, cooldown_until INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, last_success INTEGER NOT NULL DEFAULT 0);
 INSERT OR IGNORE INTO provider_settings(id,enabled,per_minute,per_day,images_per_minute) VALUES('met',1,300,3000,60);
 CREATE TABLE IF NOT EXISTS provider_policy_revisions (provider_id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS provider_contacts (provider_id TEXT PRIMARY KEY, email TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS provider_requests (provider_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS provider_requests_at ON provider_requests(provider_id,at);
`;
export type Policy={id:string;name:string;authentication:string;rights:string;documentation:string;terms:string;reviewed:string;publishedLimit:string;ceilings:{perMinute:number;perDay:number;imagesPerMinute:number};minIntervalMs:number;imageIntervalMs:number;metadataHost?:string;metadataPrefix?:string;imageHost?:string;imagePrefix?:string;contactRequired?:boolean;keyRequired?:boolean;metadataIntervalMs?:number};
type Clock={now:()=>number;sleep:(ms:number)=>Promise<void>};
const systemClock:Clock={now:Date.now,sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms))};
const DAY=86_400_000, MINUTE=60_000, MAX_QUEUE=32;
export class ProviderGateway {
  private readonly db:DatabaseSync;
  private readonly policy:Policy;
  private readonly clock:Clock;
  private readonly cache:ProviderCache;
  private readonly credential:()=>string|null;
  private readonly credentialSource:()=> 'external'|'stored'|'none';
  private cacheEpoch=0;
  private cacheHits=0;
  private pending=new Map<string,PendingRequest>();
  private tail:Promise<unknown>=Promise.resolve();
  private queued=0;
  private generation=0;
  constructor(db:DatabaseSync, policy:Policy=MET_POLICY, clock:Clock=systemClock,cacheDb:DatabaseSync=db,credential:()=>string|null=()=>null,credentialSource:()=> 'external'|'stored'|'none'=()=>credential()?'external':'none'){this.credential=credential;this.credentialSource=credentialSource;this.db=db;this.policy=policy;this.clock=clock;this.cache=new ProviderCache(cacheDb,policy.id);this.db.prepare('INSERT OR IGNORE INTO provider_settings(id,enabled,per_minute,per_day,images_per_minute) VALUES(?,?,?,?,?)').run(policy.id,policy.id==='met'?1:0,policy.ceilings.perMinute,policy.ceilings.perDay,policy.ceilings.imagesPerMinute);this.migrateBudgets();}
  get id(){return this.policy.id;}
  private migrateBudgets(){
    const prior=this.policy.id==='met'?[120,1000,30]:['chicago','cleveland'].includes(this.policy.id)?[30,600,20]:this.policy.id==='smithsonian'?[10,800,8]:null;
    if(!prior)return;
    // Apply once, and only to an unchanged complete legacy budget tuple.
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const revision=this.db.prepare('SELECT revision FROM provider_policy_revisions WHERE provider_id=?').get(this.id);
      if(!revision){
        const c=this.policy.ceilings;
        this.db.prepare('UPDATE provider_settings SET per_minute=?,per_day=?,images_per_minute=? WHERE id=? AND per_minute=? AND per_day=? AND images_per_minute=?').run(c.perMinute,c.perDay,c.imagesPerMinute,this.id,...prior);
        this.db.prepare('INSERT INTO provider_policy_revisions(provider_id,revision) VALUES(?,1)').run(this.id);
      }
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  private row(){
    return this.db.prepare('SELECT * FROM provider_settings WHERE id=?').get(this.policy.id)!;
  }
  settings():ProviderSettings{
    const r=this.row();
    return {enabled:r.enabled===1,perMinute:Number(r.per_minute),perDay:Number(r.per_day),imagesPerMinute:Number(r.images_per_minute)};
  }
  contact():string|null {
    const row=this.db.prepare('SELECT email FROM provider_contacts WHERE provider_id=?').get(this.policy.id);
    return row?String(row.email):null;
  }
  configureContact(input:unknown){
    if(!this.policy.contactRequired)throw new ProviderError('This provider does not use a contact address');
    const value=(input as {email?:unknown}|null)?.email;
    if(typeof value!=='string')throw new ProviderError('Enter a valid contact email');
    const email=value.trim();
    if(!email){
      if(this.settings().enabled)throw new ProviderError('Disable this provider before removing its contact address');
      this.db.prepare('DELETE FROM provider_contacts WHERE provider_id=?').run(this.policy.id);
    }else{
      if(email.length>254||! /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email))throw new ProviderError('Enter a valid contact email');
      this.db.prepare('INSERT INTO provider_contacts(provider_id,email) VALUES(?,?) ON CONFLICT(provider_id) DO UPDATE SET email=excluded.email').run(this.policy.id,email);
    }
    return this.status();
  }
  update(input:unknown){
    if(!input||typeof input!=='object'||Array.isArray(input))throw new ProviderError('Invalid provider settings');
    const s=input as Record<string,unknown>;
    const within=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=1&&v<=max;
    if(typeof s.enabled!=='boolean'||!within(s.perMinute,this.policy.ceilings.perMinute)||!within(s.perDay,this.policy.ceilings.perDay)||!within(s.imagesPerMinute,this.policy.ceilings.imagesPerMinute))throw new ProviderError('Limits must be positive integers within application ceilings');
    if(s.enabled&&this.policy.keyRequired&&!this.credential())throw new ProviderError('Configure a provider API key before enabling');
    if(s.enabled&&this.policy.contactRequired&&!this.contact())throw new ProviderError('Configure a contact email before enabling this provider');
    const prior=this.settings();
    this.db.prepare('UPDATE provider_settings SET enabled=?,per_minute=?,per_day=?,images_per_minute=? WHERE id=?').run(s.enabled?1:0,s.perMinute,s.perDay,s.imagesPerMinute,this.policy.id);
    if(prior.enabled!==s.enabled){this.generation++;this.cache.clear();this.cacheEpoch++;this.pending.clear();}
    return this.status();
  }
  configureCache(input:unknown){
    const limit=(input as {limitMiB?:unknown}|null)?.limitMiB;
    if(typeof limit!=='number'||!Number.isInteger(limit)||limit<0||limit>MAX_CACHE_MIB)throw new ProviderError('Cache limit must be a whole number from 0 to 2048 MiB');
    this.cacheEpoch++;this.cache.setLimit(limit,this.clock.now());return this.status();
  }
  credentialChanged(){this.generation++;this.cacheEpoch++;this.pending.clear();this.cache.clear();this.db.prepare('UPDATE provider_settings SET last_success=0 WHERE id=?').run(this.policy.id);return this.status();}
  clearCache(){this.cacheEpoch++;this.cache.clear();this.pending.clear();return this.status();}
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
      MAX(at) AS lastRequest, MAX(CASE WHEN kind!='metadata' THEN at END) AS lastImage, MAX(CASE WHEN kind='metadata' THEN at END) AS lastMetadata
      FROM provider_requests WHERE provider_id=?`).get(now-MINUTE,now-MINUTE,this.policy.id)!;
    return {daily:Number(r.daily),minute:Number(r.minute),imagesMinute:Number(r.imagesMinute),downloads:Number(r.downloads),imageBytes:Number(r.imageBytes),lastRequest:r.lastRequest===null?null:Number(r.lastRequest),lastImage:r.lastImage===null?null:Number(r.lastImage),lastMetadata:r.lastMetadata===null?null:Number(r.lastMetadata)};
  }
  status(){
    const now=this.clock.now(),r=this.row();
    const cache=this.cache.stats(now);
    return {policy:this.policy,settings:this.settings(),usage:this.usage(now),cacheHits:this.cacheHits,cacheEntries:cache.entries,cache,credentialSource:this.policy.keyRequired?this.credentialSource():null,configured:(!this.policy.contactRequired||!!this.contact())&&(!this.policy.keyRequired||!!this.credential()),queued:this.queued,cooldownUntil:Number(r.cooldown_until),blocked:r.blocked===1,lastSuccess:Number(r.last_success)};
  }
  assertEnabled(){if(!this.settings().enabled)throw new ProviderError('Provider is disabled in Settings');if(this.policy.keyRequired&&!this.credential())throw new ProviderError('Provider API key is not configured');if(this.policy.contactRequired&&!this.contact())throw new ProviderError('Provider contact email is not configured');}
  private check(){
    this.assertEnabled();
    const r=this.row(),now=this.clock.now();
    if(r.blocked===1)throw new ProviderError('Provider paused after HTTP 403; review access and resume in Settings');
    if(Number(r.cooldown_until)>now)throw new ProviderError('Provider is cooling down after upstream throttling or overload');
  }
  private validate(spec:RequestSpec){
    const u=new URL(spec.url);
    const met=this.policy.id==='met';
    const host=spec.kind==='metadata'?(this.policy.metadataHost??(met?'collectionapi.metmuseum.org':'')):(this.policy.imageHost??(met?'images.metmuseum.org':''));
    const prefix=spec.kind==='metadata'?(this.policy.metadataPrefix??(met?'/public/collection/':'')):(this.policy.imagePrefix??'/');
    const alternateThumbnail=this.policy.id==='wikimedia'&&spec.kind==='preview'&&u.host==='thumb.wikimedia.org'&&u.pathname.startsWith('/wikipedia/commons/thumb/');
    if(!host||!prefix||u.protocol!=='https:'||u.username||u.password||u.hash||(u.host!==host&&!alternateThumbnail)||!u.pathname.startsWith(prefix))throw new ProviderError('Untrusted provider URL');
  }
  private async execute(spec:RequestSpec,send:()=>Promise<Buffer>,generation:number,subscribers:Set<AbortSignal|undefined>){
    for(;;){
      if(!wanted(subscribers))throw new ProviderError('Preview no longer requested');
      if(generation!==this.generation)throw new ProviderError('Provider configuration changed; retry');
      this.check();
      const now=this.clock.now(),s=this.settings(),u=this.usage(now);
      if(u.daily>=s.perDay)throw new ProviderError('Daily provider budget exhausted (rolling 24 hours)');
      if(u.minute>=s.perMinute)throw new ProviderError('Minute provider budget exhausted; try again later');
      if(spec.kind!=='metadata'&&u.imagesMinute>=s.imagesPerMinute)throw new ProviderError('Image request budget exhausted; try again later');
      const wait=Math.max(0,(u.lastRequest===null?0:u.lastRequest+this.policy.minIntervalMs-now),spec.kind==='metadata'||u.lastImage===null?0:u.lastImage+this.policy.imageIntervalMs-now,spec.kind==='metadata'&&u.lastMetadata!==null?u.lastMetadata+(this.policy.metadataIntervalMs??0)-now:0);
      if(wait>0){await this.clock.sleep(wait);continue;}
      if(spec.fresh)this.cache.delete(spec.kind+':'+spec.url);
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
        if(e.status===429||e.status===503){
          const v=e.retryAfter??'';
          const parsed=/^\d+$/.test(v)?this.clock.now()+Number(v)*1000:Date.parse(v);
          const until=Number.isSafeInteger(parsed)?Math.max(this.clock.now()+MINUTE,parsed):this.clock.now()+MINUTE;
          this.db.prepare('UPDATE provider_settings SET cooldown_until=MAX(cooldown_until,?) WHERE id=?').run(until,this.policy.id);
        }
        throw error;
      }
    }
  }
  // Read an existing cached metadata response without dispatching upstream or extending its TTL.
  cachedMetadata=(url:string):Buffer|null=>{this.validate({url,kind:'metadata'});this.check();const hit=this.cache.get('metadata:'+url,this.clock.now());if(hit)this.cacheHits++;return hit;};
  request:ProviderTransport=async(spec,send)=>{
    this.validate(spec);this.check();
    const signal=previewContext.getStore();
    if(signal?.aborted)throw new ProviderError('Preview no longer requested');
    const key=spec.kind+':'+spec.url;
    const now=this.clock.now();
    const cacheable=!spec.fresh&&spec.kind!=='download';
    if(cacheable){
      const hit=this.cache.get(key,now);
      if(hit){this.cacheHits++;return hit;}
      const running=this.pending.get(key);
      if(running){running.subscribers.add(signal);this.cacheHits++;return running.work;}
    }
    if(this.queued>=MAX_QUEUE)throw new ProviderError('Provider request queue is full; retry shortly');
    this.queued++;
    const generation=this.generation,epoch=this.cacheEpoch;
    const subscribers=new Set<AbortSignal|undefined>([signal]);
    const work=this.tail.then(()=>this.execute(spec,send,generation,subscribers)).then(bytes=>{
      if(cacheable&&generation===this.generation&&epoch===this.cacheEpoch){
        const ttl=spec.kind==='preview'?7*DAY:(spec.search||new URL(spec.url).pathname.endsWith('/search')||(this.id==='cleveland'&&new URL(spec.url).pathname==='/api/artworks'))?15*MINUTE:DAY;
        const now=this.clock.now();
        this.cache.put(key,bytes,now+Math.min(ttl,spec.cacheMaxAgeMs??ttl),now);
      }
      return bytes;
    }).finally(()=>{this.queued--;if(this.pending.get(key)?.work===work)this.pending.delete(key);});
    this.tail=work.catch(()=>{});
    if(cacheable)this.pending.set(key,{work,subscribers});
    return work;
  };
}

import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {lstatSync} from 'node:fs';
import {checked} from './library.ts';
import {BackupError,verified,database,transfer,createManagedBackup} from './backup.ts';
import {MET_POLICY,CHICAGO_POLICY,CLEVELAND_POLICY,SMITHSONIAN_POLICY,WIKIMEDIA_POLICY} from './provider-gateway.ts';

type Row=Record<string,any>;
type Choice='current'|'backup'|'merge';
type Conflict={id:string;kind:string;label:string;current:string;backup:string};
type Catalog={artwork:Row[];derivatives:Row[];collections:Row[];collection_members:Row[];provider_settings:Row[];provider_contacts:Row[];provider_policy_revisions:Row[];asset_tokens:Row[];provider_imports:Row[];met_imports:Row[]};
const tables=['artwork','derivatives','collections','collection_members','provider_settings','provider_contacts','provider_policy_revisions','asset_tokens','provider_imports','met_imports'] as const;
const ID=/^[0-9a-f]{64}$/;
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const policies=[MET_POLICY,CHICAGO_POLICY,CLEVELAND_POLICY,SMITHSONIAN_POLICY,WIKIMEDIA_POLICY];
const key=(r:Row)=>String(r.id);
const json=(r:unknown)=>JSON.stringify(r);
function catalog(db:DatabaseSync):Catalog{
  return Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()])) as Catalog;
}
function map(rows:Row[],id:(r:Row)=>string=key){return new Map(rows.map(r=>[id(r),r]));}
function members(c:Catalog,id:string){return c.collection_members.filter(r=>r.collection_id===id).map(r=>String(r.artwork_id)).sort();}
function asciiName(s:string){return s.replace(/[A-Z]/g,c=>c.toLowerCase());}
function validateIncoming(c:Catalog){
  for(const r of c.artwork){
    if(!ID.test(r.id)||typeof r.title!=='string'||!r.title.trim()||r.title.length>500||typeof r.artist!=='string'||r.artist.length>500||typeof r.license!=='string'||r.license.length>500||typeof r.source!=='string'||! /^[a-z][a-z0-9-]{0,39}$/.test(r.source)||!Number.isInteger(r.width)||!Number.isInteger(r.height)||r.width<1||r.height<1||r.width*r.height>40000000)throw new BackupError('Invalid artwork metadata in backup');
  }
  for(const r of c.collections)if(!UUID.test(r.id)||typeof r.name!=='string'||!r.name.trim()||r.name.length>100||typeof r.description!=='string'||r.description.length>1000)throw new BackupError('Invalid collection metadata in backup');
  for(const r of c.provider_settings){
    const p=policies.find(p=>p.id===r.id);
    if(!p||![0,1].includes(r.enabled)||![0,1].includes(r.blocked)||!Number.isSafeInteger(r.cooldown_until)||r.cooldown_until<0||!Number.isSafeInteger(r.last_success)||r.last_success<0||
      !Number.isInteger(r.per_minute)||r.per_minute<1||r.per_minute>p.ceilings.perMinute||
      !Number.isInteger(r.per_day)||r.per_day<1||r.per_day>p.ceilings.perDay||
      !Number.isInteger(r.images_per_minute)||r.images_per_minute<1||r.images_per_minute>p.ceilings.imagesPerMinute)throw new BackupError('Unsupported provider configuration in backup');
  }
  for(const r of c.provider_contacts)if(r.provider_id!=='chicago'||typeof r.email!=='string'||r.email.length>254||! /^[^\s@\x00-\x1f\x7f]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(r.email))throw new BackupError('Invalid provider contact in backup');
  if(c.provider_settings.some(r=>r.id==='chicago'&&r.enabled===1)&&!c.provider_contacts.some(r=>r.provider_id==='chicago'))throw new BackupError('Enabled Chicago provider has no contact');
  for(const r of c.provider_policy_revisions)if(!policies.some(p=>p.id===r.provider_id)||r.revision!==1)throw new BackupError('Unsupported provider policy revision');
  for(const r of c.asset_tokens)if(!UUID.test(r.id)||!ID.test(r.digest)||typeof r.name!=='string'||!r.name.trim()||r.name.length>100||!Number.isFinite(Date.parse(r.created_at))||(r.revoked_at!==null&&!Number.isFinite(Date.parse(r.revoked_at))))throw new BackupError('Invalid access token record');
  for(const r of c.provider_imports)if(!policies.some(p=>p.id===r.provider_id)||!(r.provider_id==='smithsonian'?/^edanmdm:[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(r.object_id)&&!r.object_id.includes('..'):/^\d+$/.test(r.object_id))||!ID.test(r.artwork_id)||(r.license!=='CC0'&&!(r.provider_id==='wikimedia'&&r.license==='Public domain'))||typeof r.source_url!=='string'||!r.source_url.startsWith('https://')||r.source_url.length>2048||typeof r.object_date!=='string'||r.object_date.length>500)throw new BackupError('Invalid provider provenance');
}
function providerConfig(c:Catalog,id:string,cache:Map<string,number>){
  const r=c.provider_settings.find(r=>r.id===id);
  if(!r)return null;
  return {enabled:r.enabled,per_minute:r.per_minute,per_day:r.per_day,images_per_minute:r.images_per_minute,contact:c.provider_contacts.find(r=>r.provider_id===id)?.email??null,cache:cache.get(id)??512};
}
function prepare(source:string,bundle:string){
  const v=verified(bundle),oldDb=database(source,'catalog.sqlite3'),inDb=database(bundle,'catalog.sqlite3'),cacheDb=database(source,'provider-cache.sqlite3');
  try{
    const current=catalog(oldDb),incoming=catalog(inDb);
    validateIncoming(incoming);
    const currentCache=new Map(cacheDb.prepare('SELECT provider_id,limit_mib FROM cache_preferences').all().map(r=>[String(r.provider_id),Number(r.limit_mib)]));
    const incomingCache=new Map(v.m.cachePreferences.map(r=>[r.providerId,r.limitMiB]));
    const conflicts:Conflict[]=[];
    const add=(kind:string,id:string,label:string,a:unknown,b:unknown)=>{
      if(json(a)!==json(b))conflicts.push({id:kind+':'+id,kind,label,current:json(a),backup:json(b)});
    };
    const artwork=map(current.artwork);
    for(const r of incoming.artwork){const a=artwork.get(r.id);if(a){
      if(a.format!==r.format||a.width!==r.width||a.height!==r.height)throw new BackupError('Conflicting original dimensions or format');
      add('Artwork',r.id,r.title,{title:a.title,artist:a.artist,source:a.source,license:a.license},{title:r.title,artist:r.artist,source:r.source,license:r.license});
    }}
    const derivatives=map(current.derivatives);
    for(const r of incoming.derivatives){const a=derivatives.get(r.id);if(a){
      if(a.sha256!==r.sha256||a.artwork_id!==r.artwork_id)throw new BackupError('Conflicting derivative identity');
      const title=incoming.artwork.find(v=>v.id===r.artwork_id)?.title??r.id;
      add('Prepared version',r.id,title,{approved:!!a.approved,details:JSON.parse(a.details)},{approved:!!r.approved,details:JSON.parse(r.details)});
    }}
    const collections=map(current.collections);
    for(const r of incoming.collections){
      const a=collections.get(r.id);
      if(a)add('Collection',r.id,r.name,{name:a.name,description:a.description,members:members(current,r.id)},{name:r.name,description:r.description,members:members(incoming,r.id)});
      const other=current.collections.find(a=>a.id!==r.id&&asciiName(a.name)===asciiName(r.name));
      if(other)add('Collection name',r.id,r.name,{id:other.id,name:other.name,action:'Keep name; rename incoming if both remain'},{id:r.id,name:r.name,action:'Keep backup name; rename current if both remain'});
    }
    for(const r of incoming.provider_settings){
      const a=providerConfig(current,r.id,currentCache),b=providerConfig(incoming,r.id,incomingCache);
      if(a)add('Provider',r.id,r.id,a,b);
    }
    const provKey=(r:Row)=>r.provider_id+':'+r.object_id;
    const provenance=map(current.provider_imports,provKey);
    for(const r of incoming.provider_imports){const a=provenance.get(provKey(r));if(a)add('Provenance',provKey(r),r.provider_id+' '+r.object_id,a,r);}
    const tokens=map(current.asset_tokens);
    for(const r of incoming.asset_tokens){const a=tokens.get(r.id);if(a){
      if(a.digest!==r.digest)throw new BackupError('Conflicting access token identity');
      add('Access token',r.id,r.name,{name:a.name,revokedAt:a.revoked_at},{name:r.name,revokedAt:r.revoked_at});
    }}
    const counts={originals:incoming.artwork.length,derivatives:incoming.derivatives.length,collections:incoming.collections.length,newOriginals:incoming.artwork.filter(r=>!artwork.has(r.id)).length,newDerivatives:incoming.derivatives.filter(r=>!derivatives.has(r.id)).length,newCollections:incoming.collections.filter(r=>!collections.has(r.id)).length};
    const planId=createHash('sha256').update(json({manifest:v.m,conflicts,counts})).digest('hex');
    return {current,incoming,currentCache,incomingCache,manifest:v.m,conflicts,counts,planId};
  }finally{oldDb.close();inDb.close();cacheDb.close();}
}
export function previewMerge(source:string,bundle:string){
  const p=prepare(source,bundle);return {planId:p.planId,conflicts:p.conflicts,counts:p.counts};
}
function insert(db:DatabaseSync,table:string,row:Row,columns:string[],conflict:string,update=true){
  const assignments=columns.filter(c=>!conflict.split(',').includes(c)).map(c=>c+'=excluded.'+c);
  db.prepare('INSERT INTO '+table+' ('+columns.join(',')+') VALUES ('+columns.map(()=>'?').join(',')+') ON CONFLICT('+conflict+') '+(update&&assignments.length?'DO UPDATE SET '+assignments.join(','):'DO NOTHING')).run(...columns.map(c=>row[c]));
}
export function mergeBackup(source:string,bundle:string,input:unknown){
  const data=input as {planId?:unknown;choices?:unknown;restoreTokens?:unknown}|null;
  if(!data||typeof data.planId!=='string'||!data.choices||typeof data.choices!=='object'||Array.isArray(data.choices)||typeof data.restoreTokens!=='boolean')throw new BackupError('Review the restore plan and resolve every collision');
  const p=prepare(source,bundle);
  if(data.planId!==p.planId)throw new BackupError('Library or backup changed; preview restore again');
  const choices=data.choices as Record<string,Choice>;
  if(Object.keys(choices).length!==p.conflicts.length||p.conflicts.some(c=>!['current','backup',...(c.kind==='Collection'?['merge']:[])].includes(choices[c.id])))throw new BackupError('Resolve every collision before restoring');
  const take=(kind:string,id:string)=>choices[kind+':'+id]!=='current';
  // A complete verified recovery point is required before any library mutation.
  const recovery=createManagedBackup(source);
  const current=p.current,incoming=p.incoming;
  const db=new DatabaseSync(checked(join(source,'catalog.sqlite3')));
  
  try{
    db.exec('PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF');
    db.prepare('ATTACH DATABASE ? AS cache_restore').run(checked(join(source,'provider-cache.sqlite3')));
    db.prepare('ATTACH DATABASE ? AS restored').run(checked(join(bundle,'catalog.sqlite3')));
    db.exec('BEGIN IMMEDIATE');
    // Originals and prepared files are content-addressed. Existing bytes must match.
    // New files are copied before committing catalog rows; an interrupted restore may leave unreferenced files.
    for(const f of p.manifest.files){
      if(f.path==='catalog.sqlite3')continue;
      const e={...f,max:f.path.startsWith('prepared/')?5*1024*1024:20*1024*1024};
      let exists=true;
      try{lstatSync(checked(join(source,f.path)));}catch(err){if((err as NodeJS.ErrnoException).code==='ENOENT')exists=false;else throw err;}
      if(exists)transfer(source,e);else transfer(bundle,e,source);
    }
    for(const r of incoming.artwork)if(take('Artwork',r.id))insert(db,'artwork',r,['id','title','artist','source','license','format','width','height'],'id');
    for(const r of incoming.derivatives)if(take('Prepared version',r.id))insert(db,'derivatives',r,['id','artwork_id','sha256','details','approved'],'id');
    for(const r of incoming.provider_imports)if(take('Provenance',r.provider_id+':'+r.object_id))insert(db,'provider_imports',r,['provider_id','object_id','artwork_id','source_url','object_date','license'],'provider_id,object_id');
    // Legacy Met associations are derived from the merged authoritative provenance.
    db.exec("DELETE FROM met_imports; INSERT INTO met_imports SELECT CAST(object_id AS INTEGER),artwork_id,source_url,object_date FROM provider_imports WHERE provider_id='met'");
    const allCollections=map(current.collections.map(r=>({...r})));
    const changed=new Set<string>();
    for(const r of incoming.collections)if(take('Collection',r.id)){
      // Merge retains current metadata and unions memberships for the same stable ID.
      if(choices['Collection:'+r.id]!=='merge')allCollections.set(r.id,{...r});
      changed.add(r.id);
    }
    // Resolve name collisions without deleting either stable collection ID.
    const reserved=new Set([...allCollections.values()].map(r=>asciiName(r.name)));
    const rename=(r:Row)=>{
      let i=1,name:string;
      do{const suffix=' (restored '+i+++')';name=r.name.slice(0,100-suffix.length)+suffix;}while(reserved.has(asciiName(name)));
      reserved.add(asciiName(name));r.name=name;
    };
    const byName=new Map<string,Row>();
    for(const r of allCollections.values()){
      const prior=byName.get(asciiName(r.name));
      if(!prior){byName.set(asciiName(r.name),r);continue;}
      const incomingRow=choices['Collection name:'+r.id]!==undefined?r:prior;
      const preferBackup=choices['Collection name:'+incomingRow.id]==='backup';
      const keep=preferBackup?incomingRow:(incomingRow===r?prior:r);
      const other=keep===r?prior:r;
      const name=asciiName(keep.name);rename(other);byName.set(name,keep);byName.set(asciiName(other.name),other);
    }
    // Temporary unique names avoid transient UNIQUE violations during renames/swaps.
    for(const r of current.collections)if(allCollections.get(r.id)?.name!==r.name)db.prepare('UPDATE collections SET name=? WHERE id=?').run('restore-'+r.id,r.id);
    for(const r of allCollections.values())insert(db,'collections',r,['id','name','description'],'id');
    for(const id of changed){
      db.prepare('DELETE FROM collection_members WHERE collection_id=?').run(id);
      const selected=choices['Collection:'+id]==='merge'?[...new Set([...members(current,id),...members(incoming,id)])]:members(incoming,id);
      for(const art of selected)db.prepare('INSERT INTO collection_members VALUES(?,?)').run(id,art);
    }
    const settings=map(current.provider_settings);
    for(const r of incoming.provider_settings){
      const a=settings.get(r.id),use=take('Provider',r.id);
      const selected=use?r:a!;
      const merged={...selected,cooldown_until:Math.max(a?.cooldown_until??0,r.cooldown_until),blocked:Math.max(a?.blocked??0,r.blocked),last_success:Math.max(a?.last_success??0,r.last_success)};
      insert(db,'provider_settings',merged,['id','enabled','per_minute','per_day','images_per_minute','cooldown_until','blocked','last_success'],'id');
      if(use){
        db.prepare('DELETE FROM provider_contacts WHERE provider_id=?').run(r.id);
        const contact=incoming.provider_contacts.find(c=>c.provider_id===r.id);
        if(contact)insert(db,'provider_contacts',contact,['provider_id','email'],'provider_id');
        db.prepare('INSERT INTO cache_restore.cache_preferences VALUES(?,?) ON CONFLICT(provider_id) DO UPDATE SET limit_mib=excluded.limit_mib').run(r.id,p.incomingCache.get(r.id)??512);
      }
    }
    for(const r of incoming.provider_policy_revisions)insert(db,'provider_policy_revisions',r,['provider_id','revision'],'provider_id',false);
    // Preserve the stricter request accounting rather than resetting rolling quotas.
    db.exec("INSERT INTO provider_requests SELECT provider_id,at,kind,bytes FROM restored.provider_requests WHERE at >= "+(Date.now()-86400000)+" AND NOT EXISTS (SELECT 1 FROM main.provider_requests p WHERE p.provider_id=restored.provider_requests.provider_id AND p.at=restored.provider_requests.at AND p.kind=restored.provider_requests.kind AND p.bytes=restored.provider_requests.bytes)");
    const existingTokens=map(current.asset_tokens);
    for(const r of incoming.asset_tokens){
      const old=existingTokens.get(r.id);
      if(!old&&!data.restoreTokens)continue;
      const selected=old&&!take('Access token',r.id)?old:r;
      // A revocation in either catalog always wins.
      const revoked=old?.revoked_at??r.revoked_at??null;
      insert(db,'asset_tokens',{...selected,revoked_at:revoked},['id','name','digest','created_at','revoked_at'],'id');
    }
    db.exec('DELETE FROM cache_restore.cached_responses');
    if(db.prepare('PRAGMA foreign_key_check').get())throw new BackupError('Merged catalog failed foreign key validation');
    db.exec('COMMIT');
    return {restored:true,recoveryBackup:recovery.id,...p.counts};
  }catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}
  finally{db.close();}
}

import {createHash,randomUUID} from 'node:crypto';
import {closeSync,constants,fstatSync,fsyncSync,linkSync,lstatSync,mkdirSync,openSync,readSync,readdirSync,renameSync,unlinkSync,writeFileSync,writeSync} from 'node:fs';
import {join,relative,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {checked,MAX_BYTES} from './library.ts';
import {CACHE_SCHEMA} from './provider-cache.ts';
import {parseRecipe,TARGET_BYTES} from './preparation.ts';

export class BackupError extends Error {}
const ID=/^[0-9a-f]{64}$/;
const BUNDLE=/^backup-[0-9a-f-]{36}$/;
export const MAX_CATALOG=1024*1024*1024;
export const MAX_MANIFEST=32*1024*1024;
const MAX_ENTRIES=100000;
const TABLES=['artwork','met_imports','derivatives','collections','collection_members','provider_settings','provider_policy_revisions','provider_contacts','provider_requests','provider_imports','asset_tokens'];
export type Entry={path:string;bytes:number;sha256:string};
type CachePreference={providerId:string;limitMiB:number};
export type BackupManifest={format:'frame-art-manager-backup';version:1;createdAt:string;files:Entry[];cachePreferences:CachePreference[]};
export type BackupSummary={id:string;createdAt:string;originals:number;derivatives:number;bytes:number};
type Expected={path:string;sha256?:string;bytes?:number;max:number};

function directory(path:string){
  const safe=checked(path);
  if(!lstatSync(safe).isDirectory())throw new BackupError('Expected directory');
  return safe;
}
function newDirectory(path:string){
  const safe=checked(path,true);
  // Never accept existing directories, including empty ones.
  mkdirSync(safe,{mode:0o700});
  return safe;
}
function inside(parent:string,child:string){const rel=relative(parent,child);return rel===''||(!rel.startsWith('..'+sep)&&rel!=='..');}
function separate(source:string,target:string){
  if(inside(source,target)||inside(target,source))throw new BackupError('Source and destination must be separate dedicated directories');
}
function regular(path:string,max:number){
  const fd=openSync(checked(path),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=fstatSync(fd);
    if(!info.isFile()||info.size<1||info.size>max)throw new BackupError('Invalid backup file size or type');
    return {fd,size:info.size};
  }catch(e){closeSync(fd);throw e;}
}
function readSmall(path:string,max:number){
  const {fd,size}=regular(path,max);
  try{
    const b=Buffer.alloc(size);let pos=0;
    while(pos<size){const n=readSync(fd,b,pos,size-pos,null);if(!n)throw new BackupError('Backup file changed during read');pos+=n;}
    if(readSync(fd,Buffer.alloc(1),0,1,null)!==0)throw new BackupError('Backup file changed during read');
    return b;
  }finally{closeSync(fd);}
}
// Copy and hash in bounded chunks; never collect artwork or a database in one giant buffer.
export function transfer(root:string,entry:Expected,destination?:string):Entry{
  const {fd,size}=regular(join(root,entry.path),entry.max);
  let out:number|undefined,temp:string|undefined;
  try{
    if(entry.bytes!==undefined&&size!==entry.bytes)throw new BackupError('Backup byte count mismatch: '+entry.path);
    if(destination){temp=checked(join(destination,entry.path+'.'+randomUUID()+'.tmp'),true);out=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}
    const hash=createHash('sha256'),chunk=Buffer.allocUnsafe(1024*1024);
    let total=0;
    while(total<size){
      const count=readSync(fd,chunk,0,Math.min(chunk.length,size-total),null);
      if(!count)throw new BackupError('Backup file changed during read');
      const bytes=chunk.subarray(0,count);hash.update(bytes);
      if(out!==undefined){let offset=0;while(offset<count){const written=writeSync(out,bytes,offset,count-offset);if(!written)throw new BackupError('Backup write failed');offset+=written;}}
      total+=count;
    }
    if(readSync(fd,chunk,0,1,null)!==0)throw new BackupError('Backup file changed during read');
    const sha256=hash.digest('hex');
    if(entry.sha256!==undefined&&sha256!==entry.sha256)throw new BackupError('Backup checksum mismatch: '+entry.path);
    if(out!==undefined){fsyncSync(out);linkSync(temp!,checked(join(destination!,entry.path),true));}
    return {path:entry.path,bytes:total,sha256};
  }finally{closeSync(fd);if(out!==undefined)closeSync(out);if(temp)try{unlinkSync(temp);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
}
export function database(root:string,name:string){
  const path=checked(join(root,name));
  for(const suffix of ['', '-wal','-shm','-journal']){
    try{const info=lstatSync(checked(path+suffix));if(!info.isFile())throw new BackupError('Unsafe database file');}
    catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT'||!suffix)throw e;}
  }
  const db=new DatabaseSync(path,{readOnly:true});
  try{db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');return db;}catch(e){db.close();throw e;}
}
function inspectCatalog(root:string):Expected[]{
  const db=database(root,'catalog.sqlite3');
  try{
    const objects=db.prepare("SELECT name,type FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all();
    if(objects.some(o=>!['table','index'].includes(String(o.type))||(o.type==='table'&&!TABLES.includes(String(o.name))))||
       TABLES.some(t=>!objects.some(o=>o.type==='table'&&o.name===t)))throw new BackupError('Unsupported catalog schema; use a matching application version');
    const integrity=db.prepare('PRAGMA integrity_check(1)').get();
    if(!integrity||Object.values(integrity)[0]!=='ok'||db.prepare('PRAGMA foreign_key_check').get())throw new BackupError('Catalog integrity check failed');
    const result:Expected[]=[];
    for(const row of db.prepare('SELECT id,format FROM artwork ORDER BY id').iterate()){
      if(typeof row.id!=='string'||!ID.test(row.id)||!['PNG','JPEG'].includes(String(row.format)))throw new BackupError('Invalid original catalog record');
      result.push({path:'originals/'+row.id+(row.format==='PNG'?'.png':'.jpg'),sha256:row.id,max:MAX_BYTES});
      if(result.length>=MAX_ENTRIES)throw new BackupError('Backup has too many files');
    }
    for(const row of db.prepare('SELECT * FROM derivatives ORDER BY id').iterate()){
      if(typeof row.id!=='string'||!ID.test(row.id)||typeof row.sha256!=='string'||!ID.test(row.sha256))throw new BackupError('Invalid derivative catalog record');
      const d=JSON.parse(String(row.details));
      const recipe=parseRecipe(d.recipe);
      if(d.id!==row.id||d.artworkId!==row.artwork_id||d.sha256!==row.sha256||!Number.isSafeInteger(d.bytes)||d.bytes<1||d.bytes>TARGET_BYTES||d.width!==recipe.width||d.height!==recipe.height||![1,2].includes(d.profileVersion)||![0,1].includes(row.approved as number))throw new BackupError('Invalid derivative metadata');
      result.push({path:'prepared/'+row.id+'.jpg',sha256:row.sha256,bytes:d.bytes,max:TARGET_BYTES});
      if(result.length>=MAX_ENTRIES)throw new BackupError('Backup has too many files');
    }
    return result;
  }finally{db.close();}
}
function preferences(value:unknown):CachePreference[]{
  if(!Array.isArray(value)||value.length>100)throw new BackupError('Invalid cache preferences');
  const seen=new Set<string>();
  return value.map(p=>{
    if(!p||typeof p.providerId!=='string'||! /^[a-z][a-z0-9-]{0,39}$/.test(p.providerId)||seen.has(p.providerId)||!Number.isInteger(p.limitMiB)||p.limitMiB<0||p.limitMiB>2048)throw new BackupError('Invalid cache preference');
    seen.add(p.providerId);return {providerId:p.providerId,limitMiB:p.limitMiB};
  });
}
function cachePreferences(source:string){
  const db=database(source,'provider-cache.sqlite3');
  try{return preferences(db.prepare('SELECT provider_id AS providerId,limit_mib AS limitMiB FROM cache_preferences ORDER BY provider_id').all());}
  finally{db.close();}
}
function summary(root:string,m:BackupManifest):BackupSummary{
  return {id:root.split(sep).at(-1)!,createdAt:m.createdAt,originals:m.files.filter(f=>f.path.startsWith('originals/')).length,
    derivatives:m.files.filter(f=>f.path.startsWith('prepared/')).length,bytes:m.files.reduce((n,f)=>n+f.bytes,0)};
}
export function parseManifest(input:unknown):BackupManifest{
  const m=input as BackupManifest;
  if(!m||m.format!=='frame-art-manager-backup'||m.version!==1||typeof m.createdAt!=='string'||!Number.isFinite(Date.parse(m.createdAt))||!Array.isArray(m.files)||m.files.length<1||m.files.length>MAX_ENTRIES)throw new BackupError('Invalid or unsupported backup manifest');
  const seen=new Set<string>();
  for(const f of m.files){
    if(!f||typeof f.path!=='string'||! /^(catalog\.sqlite3|originals\/[0-9a-f]{64}\.(png|jpg)|prepared\/[0-9a-f]{64}\.jpg)$/.test(f.path)||seen.has(f.path)||!Number.isSafeInteger(f.bytes)||f.bytes<1||f.bytes>MAX_CATALOG||typeof f.sha256!=='string'||!ID.test(f.sha256))throw new BackupError('Invalid backup file entry');
    seen.add(f.path);
  }
  m.cachePreferences=preferences(m.cachePreferences);
  return m;
}
export function manifest(root:string):BackupManifest{return parseManifest(JSON.parse(readSmall(join(root,'manifest.json'),MAX_MANIFEST).toString('utf8')));}
function assertNoSidecars(root:string){
  for(const suffix of ['-wal','-shm','-journal']){
    try{lstatSync(checked(join(root,'catalog.sqlite3'+suffix)));throw new BackupError('Backup catalog must not contain SQLite sidecars');}
    catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  }
}
export function verified(root:string){
  root=directory(root);
  const m=manifest(root);
  const byPath=new Map(m.files.map(f=>[f.path,f]));
  const catalog=byPath.get('catalog.sqlite3');
  if(!catalog)throw new BackupError('Missing backup catalog');
  assertNoSidecars(root);
  transfer(root,{...catalog,max:MAX_CATALOG});
  const expected=inspectCatalog(root);
  if(expected.length+1!==m.files.length)throw new BackupError('Backup manifest does not match catalog');
  for(const e of expected){
    const f=byPath.get(e.path);
    if(!f||f.sha256!==e.sha256||(e.bytes!==undefined&&e.bytes!==f.bytes))throw new BackupError('Backup manifest does not match catalog');
    transfer(root,{...e,bytes:f.bytes});
  }
  return {m,root};
}
export function verifyBackup(root:string){const v=verified(root);return summary(v.root,v.m);}

/** Run synchronously on the only live writer's event loop, or with the source stopped. */
export function createBackup(source:string,destination:string,allowManagedChild=false){
  source=directory(source);
  destination=checked(destination,true);
  if(!allowManagedChild)separate(source,destination);
  else if(relative(source,destination).split(sep).length!==2||relative(source,destination).split(sep)[0]!=='backups'||!BUNDLE.test(destination.split(sep).at(-1)!))throw new BackupError('Invalid managed backup destination');
  const out=newDirectory(destination);
  newDirectory(join(out,'originals'));newDirectory(join(out,'prepared'));
  const prefs=cachePreferences(source);
  const db=database(source,'catalog.sqlite3');
  try{
    // VACUUM INTO creates a transactionally consistent database snapshot (not a raw live DB copy).
    // query_only must be disabled on this read-only connection for VACUUM INTO.
    db.exec('PRAGMA query_only=OFF');
    db.prepare('VACUUM INTO ?').run(join(out,'catalog.sqlite3'));
  }finally{db.close();}
  const catalog=transfer(out,{path:'catalog.sqlite3',max:MAX_CATALOG});
  const expected=inspectCatalog(out);
  const files=[catalog,...expected.map(e=>transfer(source,e,out))];
  const m:BackupManifest={format:'frame-art-manager-backup',version:1,createdAt:new Date().toISOString(),files,cachePreferences:prefs};
  // The manifest is the completion marker. Partial bundles are never listed as valid.
  const encoded=JSON.stringify(m,null,2);
  if(Buffer.byteLength(encoded)>MAX_MANIFEST)throw new BackupError('Backup manifest too large');
  const temp=join(out,'manifest.tmp');
  writeFileSync(temp,encoded,{flag:'wx',mode:0o600,flush:true});
  renameSync(temp,join(out,'manifest.json'));
  return summary(out,m);
}
export function restoreBackup(source:string,destination:string){
  const v=verified(source);
  destination=checked(destination,true);separate(v.root,destination);
  const out=newDirectory(destination);
  newDirectory(join(out,'originals'));newDirectory(join(out,'prepared'));
  for(const f of v.m.files)transfer(v.root,{...f,max:f.path==='catalog.sqlite3'?MAX_CATALOG:f.path.startsWith('prepared/')?TARGET_BYTES:MAX_BYTES},out);
  // Cache configuration is restored, but no cached upstream payloads.
  const db=new DatabaseSync(join(out,'provider-cache.sqlite3'));
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA auto_vacuum=FULL;'+CACHE_SCHEMA);
    const put=db.prepare('INSERT INTO cache_preferences(provider_id,limit_mib) VALUES(?,?)');
    for(const p of v.m.cachePreferences)put.run(p.providerId,p.limitMiB);
  }finally{db.close();}
  inspectCatalog(out);
  return {restored:true,destination:out,...summary(v.root,v.m)};
}
export function managedBackups(source:string){
  const parent=checked(join(directory(source),'backups'),true);
  try{mkdirSync(parent,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  return directory(parent);
}
export function listBackups(source:string){
  const parent=managedBackups(source),items:BackupSummary[]=[];
  for(const name of readdirSync(parent)){
    if(!BUNDLE.test(name))continue;
    try{const root=directory(join(parent,name));items.push(summary(root,manifest(root)));}catch{/* Incomplete or malformed bundles are not listed. */}
  }
  return items.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
}
export function createManagedBackup(source:string){
  return createBackup(source,join(managedBackups(source),'backup-'+randomUUID()),true);
}
export function managedBundle(source:string,id:string){
  if(!BUNDLE.test(id))throw new BackupError('Invalid backup ID');
  return directory(join(managedBackups(source),id));
}
export function stageManagedRestore(source:string,id:string){
  const parent=managedBackups(source);
  return restoreBackup(managedBundle(source,id),join(parent,'restored-'+randomUUID()));
}

import {randomUUID,createHash} from 'node:crypto';
import {createReadStream,constants,mkdirSync,openSync,closeSync,writeSync,fsyncSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import type {Readable} from 'node:stream';
import {checked,MAX_BYTES} from './library.ts';
import {TARGET_BYTES} from './preparation.ts';
import {BackupError,MAX_MANIFEST,MAX_CATALOG,parseManifest,verified,managedBackups,verifyBackup} from './backup.ts';

const MAGIC=Buffer.from('FAMBACK1');
const MAX_ARCHIVE=100*1024*1024*1024;
export const BACKUP_MEDIA='application/x-frame-art-backup';
function checkBounds(m:ReturnType<typeof parseManifest>){
  let size=12;
  for(const f of m.files){
    const max=f.path==='catalog.sqlite3'?MAX_CATALOG:f.path.startsWith('prepared/')?TARGET_BYTES:MAX_BYTES;
    if(f.bytes>max)throw new BackupError('Backup entry exceeds supported size');
    size+=f.bytes;
  }
  if(size>MAX_ARCHIVE-MAX_MANIFEST)throw new BackupError('Backup exceeds 100 GiB archive limit');
}
export function exportArchive(root:string){
  const {m}=verified(root);checkBounds(m);
  const encoded=Buffer.from(JSON.stringify(m));
  if(encoded.length>MAX_MANIFEST)throw new BackupError('Backup manifest too large');
  const length=Buffer.alloc(4);length.writeUInt32BE(encoded.length);
  return {bytes:12+encoded.length+m.files.reduce((n,f)=>n+f.bytes,0),stream:(async function*(){
    yield MAGIC;yield length;yield encoded;
    for(const f of m.files){
      const file=createReadStream(checked(join(root,f.path)),{flags:constants.O_RDONLY|constants.O_NOFOLLOW,highWaterMark:1024*1024} as any);
      for await(const chunk of file)yield chunk;
    }
  })()};
}
export async function importArchive(source:string,stream:Readable){
  const iterator=stream[Symbol.asyncIterator]();
  let pending:Buffer=Buffer.alloc(0),total=0;
  async function take(max:number):Promise<Buffer>{
    while(!pending.length){
      const next=await iterator.next();
      if(next.done)throw new BackupError('Truncated backup archive');
      pending=Buffer.from(next.value);total+=pending.length;
      if(total>MAX_ARCHIVE)throw new BackupError('Backup exceeds 100 GiB archive limit');
    }
    const data=pending.subarray(0,max);pending=pending.subarray(data.length);return data;
  }
  async function exact(n:number){
    const result=Buffer.alloc(n);let offset=0;
    while(offset<n){const b=await take(n-offset);b.copy(result,offset);offset+=b.length;}
    return result;
  }
  const header=await exact(12);
  if(!header.subarray(0,8).equals(MAGIC))throw new BackupError('Unsupported backup archive format');
  const length=header.readUInt32BE(8);
  if(length<1||length>MAX_MANIFEST)throw new BackupError('Invalid backup manifest size');
  const m=parseManifest(JSON.parse((await exact(length)).toString('utf8')));checkBounds(m);
  const root=checked(join(managedBackups(source),'backup-'+randomUUID()),true);
  mkdirSync(root,{mode:0o700});mkdirSync(join(root,'originals'),{mode:0o700});mkdirSync(join(root,'prepared'),{mode:0o700});
  for(const f of m.files){
    const fd=openSync(checked(join(root,f.path),true),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    try{
      const hash=createHash('sha256');let left=f.bytes;
      while(left){const b=await take(Math.min(left,1024*1024));hash.update(b);let offset=0;while(offset<b.length){const n=writeSync(fd,b,offset,b.length-offset);if(!n)throw new BackupError('Archive write failed');offset+=n;}left-=b.length;}
      if(hash.digest('hex')!==f.sha256)throw new BackupError('Archive checksum mismatch: '+f.path);
      fsyncSync(fd);
    }finally{closeSync(fd);}
  }
  if(pending.length||!(await iterator.next()).done)throw new BackupError('Unexpected trailing backup data');
  // Verify using the same manifest path, but hide failed uploads from the UI.
  const temp=join(root,'manifest.json');writeFileSync(temp,JSON.stringify(m),{flag:'wx',mode:0o600,flush:true});
  try{return verifyBackup(root);}catch(e){renameSync(temp,join(root,'manifest.invalid'));throw e;}
}

import {closeSync,constants,fstatSync,openSync,readSync,mkdirSync,lstatSync,writeFileSync,renameSync,unlinkSync,linkSync} from 'node:fs';
import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {checked} from './library.ts';
import {ProviderError} from './provider-gateway.ts';

// Read an explicitly mounted secret once at startup; never return its value through HTTP.
export function smithsonianCredential(env:Record<string,string|undefined>=process.env):()=>string|null{
  const file=env.FRAME_ART_SMITHSONIAN_KEY_FILE;
  if(!file)return ()=>null;
  let fd:number|undefined;
  try{
    fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size<1||stat.size>1024)throw new Error();
    const bytes=Buffer.alloc(stat.size);let offset=0;
    while(offset<bytes.length){const n=readSync(fd,bytes,offset,bytes.length-offset,null);if(!n)throw new Error();offset+=n;}
    const key=bytes.toString('utf8').trim();
    if(!/^[A-Za-z0-9_-]{20,128}$/.test(key)||key==='DEMO_KEY')throw new Error();
    return ()=>key;
  }catch{throw new Error('Invalid or unreadable Smithsonian API key secret');}
  finally{if(fd!==undefined)closeSync(fd);}
}


const valid=(key:unknown):key is string=>typeof key==='string'&&/^[A-Za-z0-9_-]{20,128}$/.test(key)&&key!=='DEMO_KEY';
function readPrivate(path:string,max:number):Buffer|null{
  let fd:number|undefined;
  try{
    fd=openSync(checked(path),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size<1||stat.size>max||(stat.mode&0o077)!==0)throw new Error();
    const bytes=Buffer.alloc(stat.size);let offset=0;
    while(offset<bytes.length){const n=readSync(fd,bytes,offset,bytes.length-offset,null);if(!n)throw new Error();offset+=n;}
    return bytes;
  }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw new ProviderError('Unable to read local provider credential storage');}
  finally{if(fd!==undefined)closeSync(fd);}
}
function writePrivate(path:string,bytes:Buffer,replace:boolean){
  const temp=checked(path+'.'+randomUUID()+'.tmp',true);
  try{
    writeFileSync(temp,bytes,{flag:'wx',mode:0o600,flush:true});
    checked(path,true);
    if(replace)renameSync(temp,path);else linkSync(temp,path);
  }finally{try{unlinkSync(temp);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
}
/** App-owned, private persistent credential store; never part of portable library backups. */
export class ProviderCredentials{
  private readonly root:string;
  private readonly external:()=>string|null;
  private stored:string|null=null;
  constructor(root:string,external:()=>string|null=()=>null){
    this.root=root;this.external=external;
    const folder=join(root,'credentials');
    try{
      const st=lstatSync(checked(folder));
      if(!st.isDirectory()||(st.mode&0o077)!==0)throw new Error();
      const encrypted=readPrivate(join(folder,'smithsonian.enc'),1024);
      if(encrypted){
        const master=readPrivate(join(folder,'master.key'),32);
        if(!master||master.length!==32||encrypted.length<29)throw new Error();
        const decipher=createDecipheriv('aes-256-gcm',master,encrypted.subarray(0,12));
        decipher.setAAD(Buffer.from('frame-art-manager:smithsonian:v1'));
        decipher.setAuthTag(encrypted.subarray(12,28));
        const key=Buffer.concat([decipher.update(encrypted.subarray(28)),decipher.final()]).toString('utf8');
        if(!valid(key))throw new Error();
        this.stored=key;
      }
    }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw new ProviderError('Unable to open local provider credentials; check private credential storage');}
  }
  get=()=>this.external()??this.stored;
  source=(): 'external'|'stored'|'none'=>this.external()?'external':this.stored?'stored':'none';
  save(input:unknown){
    if(this.external())throw new ProviderError('API key is managed by an external secret file');
    const key=(input as {key?:unknown}|null)?.key;
    if(typeof key!=='string'||!valid(key.trim()))throw new ProviderError('Enter a valid personal API key');
    const value=key.trim(),folder=checked(join(this.root,'credentials'),true);
    try{
      try{mkdirSync(folder,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
      const st=lstatSync(checked(folder));
      if(!st.isDirectory()||(st.mode&0o077)!==0)throw new Error();
      const masterPath=join(folder,'master.key');
      let master=readPrivate(masterPath,32);
      if(!master){master=randomBytes(32);writePrivate(masterPath,master,false);}
      if(master.length!==32)throw new Error();
      const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',master,nonce);
      cipher.setAAD(Buffer.from('frame-art-manager:smithsonian:v1'));
      const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
      writePrivate(join(folder,'smithsonian.enc'),Buffer.concat([nonce,cipher.getAuthTag(),encrypted]),true);
      this.stored=value;
    }catch{throw new ProviderError('Unable to save local provider credentials');}
  }
  remove(){
    if(this.external())throw new ProviderError('API key is managed by an external secret file');
    try{unlinkSync(checked(join(this.root,'credentials','smithsonian.enc')));}
    catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw new ProviderError('Unable to remove local provider credentials');}
    this.stored=null;
  }
}

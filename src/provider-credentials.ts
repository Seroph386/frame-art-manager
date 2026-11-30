import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs';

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

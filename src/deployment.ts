import {createHash,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';

type Env=Record<string,string|undefined>;
export type AdminAccess={origins:string[];credential?:{username:string;digest:Buffer}};
const hash=(value:string)=>createHash('sha256').update(value,'utf8').digest();
const localHost=/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
function port(value:string|undefined,fallback:number):number{
  const text=value??String(fallback);
  if(!/^\d{1,5}$/.test(text)||Number(text)<1||Number(text)>65535)throw new Error('Invalid service port');
  return Number(text);
}
function bind(value:string|undefined){
  const host=value??'127.0.0.1';
  if(!['127.0.0.1','0.0.0.0'].includes(host))throw new Error('Bind address must be 127.0.0.1 or 0.0.0.0');
  return host;
}
export function deploymentConfig(env:Env){
  const adminHost=bind(env.FRAME_ART_ADMIN_BIND),adminPort=port(env.PORT,8080);
  const assetHost=bind(env.FRAME_ART_ASSET_BIND);
  const assetPort=env.FRAME_ART_ASSET_PORT===undefined?null:port(env.FRAME_ART_ASSET_PORT,8081);
  if(assetPort===adminPort)throw new Error('Asset port must differ from administration port');
  const origins=[...new Set((env.FRAME_ART_ADMIN_ORIGINS??'').split(',').map(v=>v.trim()).filter(Boolean))];
  for(const value of origins){
    let u:URL;try{u=new URL(value);}catch{throw new Error('Invalid administration origin');}
    if(!['http:','https:'].includes(u.protocol)||u.origin!==value||u.username||u.password||value.includes('*'))throw new Error('Use exact administration origins without trailing slashes');
  }
  if(adminHost!=='127.0.0.1'&&!origins.length)throw new Error('Network administration requires FRAME_ART_ADMIN_ORIGINS');
  const username=env.FRAME_ART_ADMIN_USER,secretFile=env.FRAME_ART_ADMIN_PASSWORD_FILE;
  let credential:AdminAccess['credential'];
  if(username!==undefined||secretFile!==undefined){
    if(!username||!secretFile||username.length>100||/[:\x00-\x1f\x7f]/.test(username))throw new Error('Configure both administration username and password file');
    if(origins.some(v=>v.startsWith('http:')&&!localHost.test(new URL(v).host)))throw new Error('Authenticated remote administration requires HTTPS origins');
    const password=readFileSync(secretFile,'utf8').replace(/\r?\n$/,'');
    if(password.length<12||password.length>1024||/[\x00-\x1f\x7f]/.test(password))throw new Error('Administration password must contain 12–1024 characters without control characters');
    credential={username,digest:hash(username+':'+password)};
  }
  return {adminHost,adminPort,assetHost,assetPort,access:{origins,credential} as AdminAccess};
}
export function adminRequestAllowed(access:AdminAccess,host:string,origin:string|undefined,method:string,fetchSite:string|undefined):boolean{
  const configured=access.origins.filter(value=>new URL(value).host===host);
  if(!localHost.test(host)&&!configured.length)return false;
  if(fetchSite==='cross-site')return false;
  const allowed=localHost.test(host)?['http://'+host,...configured]:configured;
  if(origin!==undefined&&!allowed.includes(origin))return false;
  if(!['GET','HEAD','OPTIONS'].includes(method)&&!localHost.test(host)&&!origin)return false;
  return true;
}
export function adminAuthenticated(access:AdminAccess,header:unknown):boolean{
  if(!access.credential)return true;
  if(typeof header!=='string'||!/^Basic [A-Za-z0-9+/]+={0,2}$/.test(header)||header.length>4096)return false;
  const decoded=Buffer.from(header.slice(6),'base64').toString('utf8');
  return timingSafeEqual(hash(decoded),access.credential.digest);
}

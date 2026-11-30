import type {ArtworkProvider,ProviderArtwork,DiscoveryPage,DiscoveryResult,ExcludedArtwork} from './providers.ts';
import {validProviderId} from './providers.ts';
import type {ProviderTransport,RequestKind,RequestSpec} from './provider-gateway.ts';
import {MetError} from './met.ts';
const BASE='https://api.si.edu/openaccess/api/v1.0/';
const PAGE_SIZE=10,MAX_PAGE=499;
type RecordValue=Record<string,any>;
const record=(v:unknown):RecordValue=>v&&typeof v==='object'&&!Array.isArray(v)?v as RecordValue:{};
const text=(v:unknown,fallback='')=>typeof v==='string'&&v.trim()?v.trim().slice(0,500):fallback;
const array=(v:unknown):unknown[]=>Array.isArray(v)?v:[];
function imageUrl(v:unknown):string|null{
  if(typeof v!=='string')return null;
  try{
    const u=new URL(v);
    if(u.protocol!=='https:'||u.host!=='ids.si.edu'||u.username||u.password||u.hash||!/^\/ids\/deliveryService\/id\/[A-Za-z0-9:\/_.-]+$/.test(u.pathname)||u.pathname.includes('..'))return null;
    // Use the provider's bounded JPEG rendition, never a raw archival download.
    u.search='';return u.href;
  }catch{return null;}
}
function normalize(row:unknown,paintings=false):{artwork:ProviderArtwork}|{excluded:ExcludedArtwork}{
  const r=record(row),id=r.url;
  if(!validProviderId('smithsonian',id))throw new MetError('Invalid Smithsonian object ID');
  const c=record(r.content),d=record(c.descriptiveNonRepeating),f=record(c.freetext);
  const title=text(record(d.title).content,text(r.title,'Untitled'));
  const exclude=(reason:ExcludedArtwork['reason'])=>({excluded:{objectId:id,title,reason}});
  if(paintings&&!array(record(c.indexedStructured).object_type).some(v=>typeof v==='string'&&/\bpaintings?\b/i.test(v)))return exclude('missing_primary_image');
  if(record(d.metadata_usage).access!=='CC0')return exclude('not_public_domain');
  const media=array(record(d.online_media).media).map(record).filter(m=>m.type==='Images'&&record(m.usage).access==='CC0');
  if(!media.length)return exclude('not_public_domain');
  const image=media.map(m=>imageUrl(m.content)).find(Boolean);
  if(!image)return exclude('unsupported_image_url');
  const artist=array(f.name).map(record).filter(n=>/artist|maker|creator|photographer|designer|painter/i.test(text(n.label))).map(n=>text(n.content)).filter(Boolean).join('; ').slice(0,500);
  const date=array(f.date).map(record).map(n=>text(n.content)).find(Boolean)??'';
  return {artwork:{objectId:id,title,artist:artist||'Unknown artist',date,license:'CC0',sourceUrl:'https://www.si.edu/object/'+encodeURIComponent(id),image:image+'?max=4096',preview:image+'?max=800'}};
}
async function bounded(response:Response,max:number){
  const reader=response.body?.getReader();if(!reader)throw new MetError('Empty Smithsonian response');
  const chunks:Uint8Array[]=[];let size=0;
  try{
    if(Number(response.headers.get('content-length'))>max)throw new MetError('Smithsonian response exceeds size limit');
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)throw new MetError('Smithsonian response exceeds size limit');chunks.push(value);}
    return Buffer.concat(chunks,size);
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export class SmithsonianClient implements ArtworkProvider{
  private readonly credential:()=>string|null;
  private readonly transport:ProviderTransport;
  private readonly request:typeof fetch;
  constructor(credential:()=>string|null,transport:ProviderTransport,request:typeof fetch=fetch){this.credential=credential;this.transport=transport;this.request=request;}
  private get(url:string,kind:RequestKind,fresh=false){
    const spec:RequestSpec={url,kind,fresh};
    return this.transport(spec,async()=>{
      const headers:Record<string,string>={Accept:kind==='metadata'?'application/json':'image/jpeg','User-Agent':'FrameArtManager/0.3.0'};
      if(kind==='metadata'){const key=this.credential();if(!key)throw new MetError('Smithsonian API key is not configured');headers['X-Api-Key']=key;}
      let response:Response;
      try{response=await this.request(url,{headers,redirect:'error',signal:AbortSignal.timeout(25000)});}catch{throw new MetError('Smithsonian network request failed');}
      if(!response.ok){await response.body?.cancel();throw new MetError('Smithsonian HTTP '+response.status,response.status,response.headers.get('retry-after')??undefined);}
      const control=response.headers.get('cache-control')??'';
      const age=Number(response.headers.get('age')??0),maxAge=control.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)/i);
      if(/(?:^|,)\s*(?:no-store|no-cache|private)\b/i.test(control))spec.cacheMaxAgeMs=0;
      else if(maxAge)spec.cacheMaxAgeMs=Math.max(0,(Number(maxAge[1])-(Number.isFinite(age)?Math.max(0,age):0))*1000);
      return bounded(response,kind==='metadata'?2*1024*1024:20*1024*1024);
    });
  }
  private async json(url:string,fresh=false){
    const bytes=await this.get(url,'metadata',fresh);
    try{const result=record(JSON.parse(bytes.toString('utf8')));if(result.status!==200)throw new Error();return record(result.response);}catch{throw new MetError('Invalid Smithsonian API response');}
  }
  private searchUrl(query:string,page:number,paintings:boolean,rows=PAGE_SIZE){
    const q='('+query+') AND online_media_type:Images AND media_usage:CC0'+(paintings?' AND object_type:Painting':'');
    return BASE+'category/art_design/search?'+new URLSearchParams({q,start:String(page*PAGE_SIZE),rows:String(rows),sort:'relevancy'});
  }
  async search(query:string,page=0,paintings=true):Promise<DiscoveryPage>{
    query=query.trim();
    if(!query||query.length>200||!Number.isInteger(page)||page<0||page>MAX_PAGE)throw new MetError('Invalid Smithsonian search or page');
    const response=await this.json(this.searchUrl(query,page,paintings));
    const total=response.rowCount;
    if(!Number.isSafeInteger(total)||total<0||!Array.isArray(response.rows)||response.rows.length>PAGE_SIZE)throw new MetError('Invalid Smithsonian search response');
    const items:ProviderArtwork[]=[],excluded:ExcludedArtwork[]=[],seen=new Set<string>();
    for(const row of response.rows){
      if(record(row).type!=='edanmdm')continue;
      const result=normalize(row,paintings),id=String('artwork'in result?result.artwork.objectId:result.excluded.objectId);
      if(seen.has(id))continue;seen.add(id);
      if('artwork'in result)items.push(result.artwork);else excluded.push(result.excluded);
    }
    return {total,page,items,excluded,failures:[],inspected:response.rows.length,nextPage:(page+1)*PAGE_SIZE<Math.min(total,(MAX_PAGE+1)*PAGE_SIZE)?page+1:null};
  }
  async searchAvailable(query:string,page=0,paintings=true,maxPages=3):Promise<DiscoveryResult>{
    if(!Number.isInteger(maxPages)||maxPages<1||maxPages>5)throw new MetError('Invalid page budget');
    const pages:DiscoveryPage[]=[];
    for(let i=0;i<maxPages;i++){const result=await this.search(query,page,paintings);pages.push(result);if(result.items.length||result.nextPage===null)break;page=result.nextPage;}
    return {pages,result:pages[pages.length-1]};
  }
  private async object(id:number|string,fresh=false){
    if(!validProviderId('smithsonian',id))throw new MetError('Invalid Smithsonian object ID');
    const row=await this.json(BASE+'content/'+encodeURIComponent(String(id)),fresh);
    if(row.url!==id||row.type!=='edanmdm')throw new MetError('Smithsonian object response ID does not match request');
    const result=normalize(row);
    if(!('artwork'in result))throw new MetError('No verified CC0 Smithsonian image');
    return result.artwork;
  }
  async testConnection(){const response=await this.json(this.searchUrl('landscape',0,false,1),true);if(!Number.isSafeInteger(response.rowCount)||!Array.isArray(response.rows))throw new MetError('Invalid Smithsonian search response');}
  async preview(id:number|string){const artwork=await this.object(id);return this.get(artwork.preview,'preview');}
  async download(id:number|string){const artwork=await this.object(id,true);return {artwork,bytes:await this.get(artwork.image,'download',true)};}
}

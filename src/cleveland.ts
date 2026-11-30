import {SearchMetadataIndex} from './search-metadata.ts';
import type { ArtworkProvider, ProviderArtwork, ExcludedArtwork, DiscoveryPage, DiscoveryResult } from './providers.ts';
import type { ProviderTransport, RequestSpec, RequestKind } from './provider-gateway.ts';
import { MetError } from './met.ts';

const BASE='https://openaccess-api.clevelandart.org/api/artworks';
const MAX_BYTES=20*1024*1024;
const MAX_PIXELS=40_000_000;
const PAGE_SIZE=10;
const MAX_PAGE=832;
const validId=(id:unknown):id is number=>typeof id==='number'&&Number.isSafeInteger(id)&&id>0;
const text=(v:unknown,fallback='')=>typeof v==='string'&&v.trim()?v.trim():fallback;
function record(v:unknown):Record<string,unknown>{
  if(!v||typeof v!=='object'||Array.isArray(v))throw new MetError('Invalid Cleveland JSON response');
  return v as Record<string,unknown>;
}
type ObjectResult={artwork:ProviderArtwork}|{excluded:ExcludedArtwork};
function optionalRecord(v:unknown):Record<string,unknown>{
  return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
}
function imageUrl(value:unknown):string|null{
  const asset=optionalRecord(value);
  if(typeof asset.url!=='string')return null;
  try{
    const u=new URL(asset.url);
    if(u.protocol!=='https:'||u.host!=='openaccess-cdn.clevelandart.org'||u.username||u.password||u.search||u.hash||!u.pathname.toLowerCase().endsWith('.jpg'))return null;
    const bytes=Number(asset.filesize),width=Number(asset.width),height=Number(asset.height);
    if(bytes>MAX_BYTES||width*height>MAX_PIXELS)return null;
    return u.href;
  }catch{return null;}
}
function normalize(v:unknown):ObjectResult{
  const obj=record(v);
  if(!validId(obj.id))throw new MetError('Invalid Cleveland object ID');
  const id=obj.id,title=text(obj.title,'Untitled');
  const exclude=(reason:ExcludedArtwork['reason']):ObjectResult=>({excluded:{objectId:id,title,reason}});
  if(obj.share_license_status!=='CC0')return exclude('not_public_domain');
  const images=optionalRecord(obj.images);
  if(!images.web)return exclude('missing_primary_image');
  const preview=imageUrl(images.web);
  if(!preview)return exclude('unsupported_image_url');
  const image=imageUrl(images.print)??preview;
  const artist=Array.isArray(obj.creators)?obj.creators.map(c=>text(optionalRecord(c).description)).filter(Boolean).join('; '):'';
  const accession=text(obj.accession_number);
  const sourceUrl=accession&&/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(accession)&&!accession.includes('..')?'https://www.clevelandart.org/art/'+encodeURIComponent(accession):BASE+'/'+id;
  return {artwork:{objectId:id,title,artist:(artist||'Unknown artist').slice(0,500),date:text(obj.creation_date),license:'CC0',sourceUrl,image,preview}};
}
async function readBounded(response:Response,max:number){
  const reader=response.body?.getReader();
  if(!reader)throw new MetError('Empty Cleveland response');
  const chunks:Uint8Array[]=[];let size=0;
  try{
    if(Number(response.headers.get('content-length'))>max)throw new MetError('Cleveland response exceeds size limit');
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)throw new MetError('Cleveland response exceeds size limit');chunks.push(value);}
    return Buffer.concat(chunks,size);
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export class ClevelandClient implements ArtworkProvider{
  private readonly transport:ProviderTransport;
  private readonly request:typeof fetch;
  private readonly searchPages:SearchMetadataIndex;
  constructor(transport:ProviderTransport,request:typeof fetch=fetch,cachedMetadata:(url:string)=>Buffer|null=()=>null){this.searchPages=new SearchMetadataIndex(cachedMetadata);this.transport=transport;this.request=request;}
  private get(url:string,kind:RequestKind,fresh=false){
    const spec:RequestSpec={url,kind,fresh};
    return this.transport(spec,async()=>{
      const headers:Record<string,string>={Accept:kind==='metadata'?'application/json':'image/jpeg','User-Agent':'FrameArtManager/0.3.0'};
      const response=await this.request(url,{headers,redirect:'error',signal:AbortSignal.timeout(25000)});
      if(!response.ok){await response.body?.cancel();throw new MetError('Cleveland HTTP '+response.status,response.status,response.headers.get('retry-after')??undefined);}
      const control=response.headers.get('cache-control')??'';
      const age=Number(response.headers.get('age')??0);
      const maxAge=control.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)/i);
      if(/(?:^|,)\s*(?:no-store|no-cache|private)\b/i.test(control))spec.cacheMaxAgeMs=0;
      else if(maxAge)spec.cacheMaxAgeMs=Math.max(0,(Number(maxAge[1])-(Number.isFinite(age)?Math.max(0,age):0))*1000);
      return readBounded(response,kind==='metadata'?2*1024*1024:20*1024*1024);
    });
  }
  private async json(url:string,fresh=false){const bytes=await this.get(url,'metadata',fresh);try{return record(JSON.parse(bytes.toString('utf8')));}catch{throw new MetError('Invalid Cleveland JSON response');}}
  private async object(id:number,fresh=false){
    if(!validId(id))throw new MetError('Invalid Cleveland object ID');
    const response=await this.json(BASE+'/'+id,fresh);
    const value=record(response.data);
    if(value.id!==id)throw new MetError('Cleveland object response ID does not match request');
    const result=normalize(value);
    if(!('artwork' in result))throw new MetError('No verified public-domain Cleveland image');
    return result.artwork;
  }
  private searchUrl(query:string,page:number,paintings:boolean,limit=PAGE_SIZE){
    const params=new URLSearchParams({q:query,has_image:'1',limit:String(limit),skip:String(page*PAGE_SIZE)});
    if(paintings)params.set('type','Painting');
    return BASE+'?'+params+'&cc0';
  }
  async search(query:string,page=0,paintings=true):Promise<DiscoveryPage>{
    query=query.trim();
    if(!query||query.length>200||!Number.isInteger(page)||page<0||page>MAX_PAGE)throw new MetError('Invalid Cleveland search or page');
    const url=this.searchUrl(query,page,paintings);
    const response=await this.json(url);
    const pagination=record(response.info),total=pagination.total;
    if(typeof total!=='number'||!Number.isSafeInteger(total)||total<0||!Array.isArray(response.data)||response.data.length>PAGE_SIZE)throw new MetError('Invalid Cleveland search response');
    const items:ProviderArtwork[]=[],excluded:ExcludedArtwork[]=[],failures:DiscoveryPage['failures']=[];
    const seen=new Set<number>();
    for(const value of response.data){
      const obj=record(value);
      if(!validId(obj.id))throw new MetError('Invalid Cleveland search object ID');
      if(seen.has(obj.id))continue;seen.add(obj.id);
      // Verify every returned record, regardless of server-side filtering.
      if(paintings&&obj.type!=='Painting')continue;
      const result=normalize(obj);
      if('artwork' in result){items.push(result.artwork);this.searchPages.remember(result.artwork.objectId,url);}else excluded.push(result.excluded);
    }
    return {total,page,items,excluded,failures,inspected:seen.size,nextPage:(page+1)*PAGE_SIZE<Math.min(total,(MAX_PAGE+1)*PAGE_SIZE)?page+1:null};
  }
  async searchAvailable(query:string,page=0,paintings=true,maxPages=3):Promise<DiscoveryResult>{
    if(!Number.isInteger(maxPages)||maxPages<1||maxPages>5)throw new MetError('Invalid page budget');
    const pages:DiscoveryPage[]=[];
    for(let i=0;i<maxPages;i++){const result=await this.search(query,page,paintings);pages.push(result);if(result.items.length||result.failures.length||result.nextPage===null)break;page=result.nextPage;}
    return {pages,result:pages[pages.length-1]};
  }
  async testConnection(){const result=await this.json(this.searchUrl('landscape',0,false,1),true);if(!Array.isArray(result.data)||!Number.isSafeInteger(record(result.info).total))throw new MetError('Invalid Cleveland search response');}
  private cachedArtwork(id:number){
    return this.searchPages.lookup(id,value=>{
      const data=record(value).data;
      if(!Array.isArray(data))return null;
      const row=data.find(v=>record(v).id===id);
      if(!row)return null;
      const result=normalize(row);
      return 'artwork'in result?result.artwork:null;
    });
  }
  async preview(id:number){const artwork=this.cachedArtwork(id)??await this.object(id);return this.get(artwork.preview,'preview');}
  async download(id:number){const artwork=await this.object(id,true);return {artwork,bytes:await this.get(artwork.image,'download',true)};}
}

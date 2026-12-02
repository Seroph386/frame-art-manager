import {SearchMetadataIndex} from './search-metadata.ts';
import type { ArtworkProvider, ProviderArtwork, ExcludedArtwork, DiscoveryPage, DiscoveryResult } from './providers.ts';
import type { ProviderTransport, RequestSpec, RequestKind } from './provider-gateway.ts';
import { MetError } from './met.ts';

const BASE='https://api.artic.edu/api/v1/artworks';
const IIIF='https://www.artic.edu/iiif/2/';
const FIELDS='id,title,artist_display,date_display,is_public_domain,image_id,artwork_type_title';
const PAGE_SIZE=10;
const MAX_PAGE=99;
const validId=(id:unknown):id is number=>typeof id==='number'&&Number.isSafeInteger(id)&&id>0;
const text=(v:unknown,fallback='')=>typeof v==='string'&&v.trim()?v.trim():fallback;
function record(v:unknown):Record<string,unknown>{
  if(!v||typeof v!=='object'||Array.isArray(v))throw new MetError('Invalid Chicago JSON response');
  return v as Record<string,unknown>;
}
type ObjectResult={artwork:ProviderArtwork}|{excluded:ExcludedArtwork};
function normalize(v:unknown):ObjectResult{
  const obj=record(v);
  if(!validId(obj.id))throw new MetError('Invalid Chicago object ID');
  const id=obj.id,title=text(obj.title,'Untitled');
  const exclude=(reason:ExcludedArtwork['reason']):ObjectResult=>({excluded:{objectId:id,title,reason}});
  if(obj.is_public_domain!==true)return exclude('not_public_domain');
  if(!obj.image_id)return exclude('missing_primary_image');
  if(typeof obj.image_id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(obj.image_id))return exclude('unsupported_image_url');
  const base=IIIF+obj.image_id+'/full/';
  return {artwork:{objectId:id,title,artist:text(obj.artist_display,'Unknown artist'),date:text(obj.date_display),license:'CC0',sourceUrl:'https://www.artic.edu/artworks/'+id,image:base+'1686,/0/default.jpg',preview:base+'843,/0/default.jpg'}};
}
async function readBounded(response:Response,max:number){
  const reader=response.body?.getReader();
  if(!reader)throw new MetError('Empty Chicago response');
  const chunks:Uint8Array[]=[];let size=0;
  try{
    if(Number(response.headers.get('content-length'))>max)throw new MetError('Chicago response exceeds size limit');
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)throw new MetError('Chicago response exceeds size limit');chunks.push(value);}
    return Buffer.concat(chunks,size);
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export class ChicagoClient implements ArtworkProvider{
  private readonly contact:()=>string|null;
  private readonly transport:ProviderTransport;
  private readonly request:typeof fetch;
  private readonly searchPages:SearchMetadataIndex;
  constructor(contact:()=>string|null,transport:ProviderTransport,request:typeof fetch=fetch,cachedMetadata:(url:string)=>Buffer|null=()=>null){this.searchPages=new SearchMetadataIndex(cachedMetadata);this.contact=contact;this.transport=transport;this.request=request;}
  private get(url:string,kind:RequestKind,fresh=false){
    const spec:RequestSpec={url,kind,fresh};
    return this.transport(spec,async()=>{
      const email=this.contact();if(!email)throw new MetError('Configure Chicago contact email in Settings');
      const headers:Record<string,string>={Accept:kind==='metadata'?'application/json':'image/jpeg','User-Agent':'FrameArtManager/0.3.0'};
      if(kind==='metadata')headers['AIC-User-Agent']='FrameArtManager ('+email+')';
      const response=await this.request(url,{headers,redirect:'error',signal:AbortSignal.timeout(25000)});
      if(!response.ok){await response.body?.cancel();throw new MetError('Chicago HTTP '+response.status,response.status,response.headers.get('retry-after')??undefined);}
      const control=response.headers.get('cache-control')??'';
      const age=Number(response.headers.get('age')??0);
      const maxAge=control.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)/i);
      if(/(?:^|,)\s*(?:no-store|no-cache|private)\b/i.test(control))spec.cacheMaxAgeMs=0;
      else if(maxAge)spec.cacheMaxAgeMs=Math.max(0,(Number(maxAge[1])-(Number.isFinite(age)?Math.max(0,age):0))*1000);
      return readBounded(response,kind==='metadata'?2*1024*1024:20*1024*1024);
    });
  }
  private async json(url:string,fresh=false){const bytes=await this.get(url,'metadata',fresh);try{return record(JSON.parse(bytes.toString('utf8')));}catch{throw new MetError('Invalid Chicago JSON response');}}
  private async object(id:number,fresh=false){
    if(!validId(id))throw new MetError('Invalid Chicago object ID');
    const response=await this.json(BASE+'/'+id+'?fields='+FIELDS,fresh);
    const value=record(response.data);
    if(value.id!==id)throw new MetError('Chicago object response ID does not match request');
    const result=normalize(value);
    if(!('artwork' in result))throw new MetError('No verified public-domain Chicago image');
    return result.artwork;
  }
  private searchUrl(query:string,page:number,paintings:boolean,limit=PAGE_SIZE){
    const params=new URLSearchParams({fields:FIELDS,limit:String(limit),page:String(page+1)});
    params.set('query[bool][must][0][multi_match][query]',query);
    for(const [i,field] of ['title^3','artist_title^2','artist_display','subject_titles','term_titles','style_title'].entries())params.set('query[bool][must][0][multi_match][fields]['+i+']',field);
    params.set('query[bool][filter][0][term][is_public_domain]','true');
    params.set('query[bool][filter][1][exists][field]','image_id');
    if(paintings)params.set('query[bool][filter][2][match_phrase][artwork_type_title]','Painting');
    return BASE+'/search?'+params;
  }
  async search(query:string,page=0,paintings=true):Promise<DiscoveryPage>{
    query=query.trim();
    if(!query||query.length>200||!Number.isInteger(page)||page<0||page>MAX_PAGE)throw new MetError('Invalid Chicago search or page (maximum 1,000 results)');
    const url=this.searchUrl(query,page,paintings);
    const response=await this.json(url);
    const pagination=record(response.pagination),total=pagination.total;
    if(typeof total!=='number'||!Number.isSafeInteger(total)||total<0||!Array.isArray(response.data)||response.data.length>PAGE_SIZE)throw new MetError('Invalid Chicago search response');
    const items:ProviderArtwork[]=[],excluded:ExcludedArtwork[]=[],failures:DiscoveryPage['failures']=[];
    const seen=new Set<number>();
    for(const value of response.data){
      const obj=record(value);
      if(!validId(obj.id))throw new MetError('Invalid Chicago search object ID');
      if(seen.has(obj.id))continue;seen.add(obj.id);
      // Verify every returned record, regardless of server-side filtering.
      if(paintings&&obj.artwork_type_title!=='Painting')continue;
      const result=normalize(obj);
      if('artwork' in result){items.push(result.artwork);this.searchPages.remember(result.artwork.objectId,url);}else excluded.push(result.excluded);
    }
    return {total,page,items,excluded,failures,inspected:seen.size,nextPage:(page+1)*PAGE_SIZE<Math.min(total,1000)?page+1:null};
  }
  async searchAvailable(query:string,page=0,paintings=true,maxPages=3):Promise<DiscoveryResult>{
    if(!Number.isInteger(maxPages)||maxPages<1||maxPages>5)throw new MetError('Invalid page budget');
    const pages:DiscoveryPage[]=[];
    for(let i=0;i<maxPages;i++){const result=await this.search(query,page,paintings);pages.push(result);if(result.items.length||result.failures.length||result.nextPage===null)break;page=result.nextPage;}
    return {pages,result:pages[pages.length-1]};
  }
  async testConnection(){const result=await this.json(this.searchUrl('landscape',0,false,1),true);if(!Array.isArray(result.data)||!Number.isSafeInteger(record(result.pagination).total))throw new MetError('Invalid Chicago search response');}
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

import type {ArtworkProvider,ProviderArtwork,ProviderLicense,DiscoveryPage,DiscoveryResult,ExcludedArtwork} from './providers.ts';
import type {ProviderTransport,RequestSpec,RequestKind} from './provider-gateway.ts';
import {SearchMetadataIndex} from './search-metadata.ts';
import {MetError} from './met.ts';

const BASE='https://commons.wikimedia.org/w/api.php';
const PAGE_SIZE=10,MAX_PAGE=99,MAX_BYTES=20*1024*1024,MAX_PIXELS=40_000_000;
const USER_AGENT='FrameArtManager/0.3.0 (https://github.com/Seroph386/frame-art-manager)';
const idValid=(id:unknown):id is number=>typeof id==='number'&&Number.isSafeInteger(id)&&id>0;
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const array=(value:unknown):unknown[]=>Array.isArray(value)?value:[];
// Metadata may contain HTML. Display only bounded plain text, never markup.
function plain(value:unknown):string{
  if(typeof value!=='string')return '';
  return value.replace(/<[^>]*>/g,' ').replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/g,m=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&#39;':"'",'&nbsp;':' '}[m]??' ')).replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,500);
}
const value=(meta:Record<string,unknown>,key:string)=>record(meta[key]).value;
function license(meta:Record<string,unknown>):ProviderLicense|null{
  const name=value(meta,'LicenseShortName'),copyright=value(meta,'Copyrighted'),attribution=value(meta,'AttributionRequired'),restrictions=value(meta,'Restrictions');
  if(attribution!==undefined&&attribution!==false&&attribution!=='false'&&attribution!=='False')return null;
  if(restrictions!==undefined&&restrictions!==''&&!(Array.isArray(restrictions)&&restrictions.length===0))return null;
  if(value(meta,'DeletionReason')||[true,'true','True'].includes(value(meta,'NonFree') as never))return null;
  if(copyright!==false&&copyright!=='False'&&copyright!=='false')return null;
  if(name==='CC0'||name==='CC0 1.0')return 'CC0';
  if(['Public domain','Public Domain','PDM','Creative Commons Public Domain Mark 1.0','Public Domain Mark 1.0','CC Public Domain Mark 1.0'].includes(typeof name==='string'?name:''))return 'Public domain';
  return null;
}
function imageUrl(raw:unknown,thumbnail=false):string|null{
  if(typeof raw!=='string'||raw.length>2048)return null;
  try{
    const u=new URL(raw);
    if(u.protocol!=='https:'||(u.host!=='upload.wikimedia.org'&&!(thumbnail&&u.host==='thumb.wikimedia.org'&&u.pathname.startsWith('/wikipedia/commons/thumb/')))||u.username||u.password||u.hash||!u.pathname.startsWith('/wikipedia/commons/'))return null;
    // Wikimedia adds provenance parameters to imageinfo URLs. Preserve the
    // documented values for their traffic accounting; reject all other queries.
    const allowed:Record<string,readonly string[]>={utm_source:['commons.wikimedia.org'],utm_campaign:['imageinfo'],utm_content:thumbnail?['original','thumbnail','thumbnail_unscaled']:['original']};
    const seen=new Set<string>();
    for(const [key,value] of u.searchParams){
      if(seen.has(key)||!Object.hasOwn(allowed,key)||!allowed[key].includes(value))return null;
      seen.add(key);
    }
    u.searchParams.sort();
    const path=decodeURIComponent(u.pathname);
    if(path.split('/').some(segment=>segment==='..'||segment==='.')||/[\x00-\x1f\x7f\\]/.test(path)||!/\.(?:jpe?g|png)$/i.test(path))return null;
    return u.href;
  }catch{return null;}
}
type Normalized={artwork:ProviderArtwork}|{excluded:ExcludedArtwork;detail?:string};
function normalize(input:unknown):Normalized{
  const page=record(input),id=page.pageid;
  if(!idValid(id)||page.ns!==6)throw new MetError('Invalid Commons file page identity');
  const file=typeof page.title==='string'&&page.title.startsWith('File:')?page.title.slice(5):'';
  const ii=record(array(page.imageinfo)[0]),meta=record(ii.extmetadata);
  const title=plain(value(meta,'ObjectName'))||plain(file.replace(/\.(?:jpg|jpeg|png)$/i,''))||'Untitled';
  const exclude=(reason:ExcludedArtwork['reason'],detail?:string):Normalized=>({excluded:{objectId:id,title,reason},detail});
  if(!file||page.missing!==undefined||!array(page.imageinfo).length)return exclude('missing_primary_image');
  const rights=license(meta);
  if(!rights)return exclude('not_public_domain');
  if(ii.mime!=='image/jpeg'&&ii.mime!=='image/png')return exclude('unsupported_image_url','unsupported MIME type');
  if(!idValid(ii.size)||!idValid(ii.width)||!idValid(ii.height))return exclude('unsupported_image_url','missing or invalid size/dimensions');
  if(ii.size>MAX_BYTES||ii.width*ii.height>MAX_PIXELS)return exclude('unsupported_image_url','original exceeds byte/pixel limit');
  const image=imageUrl(ii.url),preview=imageUrl(ii.thumburl??ii.url,true);
  if(!image)return exclude('unsupported_image_url','original URL failed validation');
  if(!preview)return exclude('unsupported_image_url','thumbnail URL failed validation');
  // When a source is smaller than the requested rendition, MediaWiki may
  // return the original as its thumbnail with a distinct provenance label.
  // Accept that label only for the very same validated original file.
  const previewUrl=new URL(preview),originalUrl=new URL(image);
  if(previewUrl.searchParams.get('utm_content')==='thumbnail_unscaled'&&
    (previewUrl.origin!==originalUrl.origin||previewUrl.pathname!==originalUrl.pathname))
    return exclude('unsupported_image_url','unscaled thumbnail does not match original');
  return {artwork:{objectId:id,title,artist:plain(value(meta,'Artist'))||'Unknown artist',date:plain(value(meta,'DateTimeOriginal')),license:rights,sourceUrl:'https://commons.wikimedia.org/wiki/Special:Redirect/page/'+id,image,preview}};
}
async function bounded(response:Response,max:number):Promise<Buffer>{
  const reader=response.body?.getReader();if(!reader)throw new MetError('Empty Commons response');
  const chunks:Uint8Array[]=[];let size=0;
  try{
    if(Number(response.headers.get('content-length'))>max)throw new MetError('Commons response exceeds size limit');
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)throw new MetError('Commons response exceeds size limit');chunks.push(value);}
    return Buffer.concat(chunks,size);
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export class WikimediaClient implements ArtworkProvider{
  private readonly transport:ProviderTransport;
  private readonly request:typeof fetch;
  private readonly searchPages:SearchMetadataIndex;
  constructor(transport:ProviderTransport,request:typeof fetch=fetch,cachedMetadata:(url:string)=>Buffer|null=()=>null){this.transport=transport;this.request=request;this.searchPages=new SearchMetadataIndex(cachedMetadata);}
  private url(params:Record<string,string>){
    return BASE+'?'+new URLSearchParams({action:'query',format:'json',formatversion:'2',maxlag:'5',prop:'imageinfo',iiprop:'url|size|mime|extmetadata',iiurlwidth:'960',iiextmetadatalanguage:'en',iiextmetadatafilter:'LicenseShortName|Copyrighted|AttributionRequired|Restrictions|DeletionReason|NonFree|Artist|ObjectName|DateTimeOriginal',...params});
  }
  private async get(url:string,kind:RequestKind,fresh=false,search=false){
    const spec:RequestSpec={url,kind,fresh,search};
    return this.transport(spec,async()=>{
      let response:Response;
      try{response=await this.request(url,{headers:{'User-Agent':USER_AGENT,Accept:kind==='metadata'?'application/json':'image/jpeg,image/png'},redirect:'error',signal:AbortSignal.timeout(25000)});}catch{throw new MetError('Commons network request failed');}
      if(!response.ok){await response.body?.cancel();throw new MetError('Commons HTTP '+response.status,response.status,response.headers.get('retry-after')??undefined);}
      const control=response.headers.get('cache-control')??'',age=Number(response.headers.get('age')??0),maxAge=control.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)/i);
      if(/(?:^|,)\s*(?:no-store|no-cache|private)\b/i.test(control))spec.cacheMaxAgeMs=0;
      else if(maxAge)spec.cacheMaxAgeMs=Math.max(0,(Number(maxAge[1])-(Number.isFinite(age)?Math.max(0,age):0))*1000);
      const bytes=await bounded(response,kind==='metadata'?2*1024*1024:MAX_BYTES);
      if(kind==='metadata'){
        let json:Record<string,unknown>;
        try{json=record(JSON.parse(bytes.toString('utf8')));}catch{throw new MetError('Invalid Commons JSON response');}
        const error=record(json.error);
        if(error.code==='maxlag'||error.code==='ratelimited'||error.code==='readonly')throw new MetError('Commons requested a pause',error.code==='ratelimited'?429:503,response.headers.get('retry-after')??undefined);
        if(json.error!==undefined)throw new MetError('Commons API rejected the request');
        if(!json.query&&!json.batchcomplete)throw new MetError('Invalid Commons API response');
      }
      return bytes;
    });
  }
  private async json(url:string,fresh=false,search=false){return record(JSON.parse((await this.get(url,'metadata',fresh,search)).toString('utf8')));}
  async search(query:string,page=0,paintings=true,fresh=false):Promise<DiscoveryPage>{
    query=query.trim();
    if(!query||query.length>200||!Number.isInteger(page)||page<0||page>MAX_PAGE)throw new MetError('Invalid Commons search or page');
    const url=this.url({generator:'search',gsrnamespace:'6',gsrsearch:query+(paintings?' painting':''),gsrlimit:String(PAGE_SIZE),gsroffset:String(page*PAGE_SIZE)});
    const response=await this.json(url,fresh,true);
    const rows=array(record(response.query).pages);
    if(rows.length>PAGE_SIZE)throw new MetError('Invalid Commons search page size');
    const items:ProviderArtwork[]=[],excluded:ExcludedArtwork[]=[],seen=new Set<number>();
    for(const row of [...rows].sort((a,b)=>Number(record(a).index??0)-Number(record(b).index??0))){
      const result=normalize(row),id=Number('artwork'in result?result.artwork.objectId:result.excluded.objectId);
      if(seen.has(id))continue;seen.add(id);
      if('artwork'in result){items.push(result.artwork);this.searchPages.remember(id,url);}else excluded.push(result.excluded);
    }
    const offset=record(response.continue).gsroffset;
    const more=page<MAX_PAGE&&typeof offset==='number'&&offset===(page+1)*PAGE_SIZE;
    // Generator results do not provide a reliable total; report only observed
    // lower bound and continuation, never imply an exact Commons result count.
    return {page,total:page*PAGE_SIZE+rows.length+(more?1:0),items,excluded,failures:[],inspected:rows.length,nextPage:more?page+1:null};
  }
  async searchAvailable(query:string,page=0,paintings=true,maxPages=3):Promise<DiscoveryResult>{
    if(!Number.isInteger(maxPages)||maxPages<1||maxPages>5)throw new MetError('Invalid page budget');
    const pages:DiscoveryPage[]=[];
    for(let i=0;i<maxPages;i++){const result=await this.search(query,page,paintings);pages.push(result);if(result.items.length||result.nextPage===null)break;page=result.nextPage;}
    return {pages,result:pages[pages.length-1]};
  }
  private async object(id:number|string,fresh=false){
    if(!idValid(id))throw new MetError('Invalid Commons file page ID');
    const result=await this.json(this.url({pageids:String(id)}),fresh);
    const rows=array(record(result.query).pages);
    if(rows.length!==1||record(rows[0]).pageid!==id)throw new MetError('Commons file response ID mismatch');
    const normalized=normalize(rows[0]);
    if(!('artwork'in normalized))throw new MetError('No verified public-domain or CC0 Commons image');
    return normalized.artwork;
  }
  private cachedArtwork(id:number|string){
    return this.searchPages.lookup(id,value=>{
      const row=array(record(record(value).query).pages).find(v=>record(v).pageid===id);
      if(!row)return null;
      const result=normalize(row);
      return 'artwork'in result?result.artwork:null;
    });
  }
  async preview(id:number|string){const artwork=this.cachedArtwork(id)??await this.object(id);return this.get(artwork.preview,'preview');}
  async download(id:number|string){const artwork=await this.object(id,true);return {artwork,bytes:await this.get(artwork.image,'download',true)};}
  async testConnection(){
    // A specific public-domain file within our size bounds, independent of search ranking.
    const title='File:Monet Water Lilies 1916.jpg';
    const response=await this.json(this.url({titles:title}),true);
    const rows=array(record(response.query).pages);
    if(rows.length!==1||!idValid(record(rows[0]).pageid)||record(rows[0]).title!==title)throw new MetError('Commons connected, but the reference file was missing or unexpected');
    const result=normalize(rows[0]);
    if(!('artwork'in result))throw new MetError('Commons connected, but the reference file was excluded: '+result.excluded.reason+(result.detail?' ('+result.detail+')':''));
  }
}

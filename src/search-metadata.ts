import type {ProviderArtwork} from './providers.ts';

/** Store only pointers to policy-controlled cache entries, never duplicate metadata.
 * Re-validate each record on use. Expired, cleared and non-cacheable data cannot
 * be recovered from this index. Each adapter owns its own bounded index.
 */
export class SearchMetadataIndex {
  private readonly pages=new Map<string,string>();
  private readonly read:(url:string)=>Buffer|null;
  constructor(read:(url:string)=>Buffer|null=()=>null){this.read=read;}
  remember(id:number|string,url:string){
    const key=String(id);this.pages.delete(key);this.pages.set(key,url);
    if(this.pages.size>500)this.pages.delete(this.pages.keys().next().value!);
  }
  lookup(id:number|string,parse:(value:unknown)=>ProviderArtwork|null):ProviderArtwork|null{
    const key=String(id),url=this.pages.get(key);
    if(!url)return null;
    // Propagate policy errors (disabled, blocked, cooldown), not bypass them.
    const bytes=this.read(url);
    if(!bytes){this.pages.delete(key);return null;}
    try{
      const artwork=parse(JSON.parse(bytes.toString('utf8')));
      return artwork?.objectId===id?artwork:null;
    }catch{return null;}
  }
}

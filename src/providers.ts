import type { ProviderGateway } from './provider-gateway.ts';

export type ProviderLicense = 'CC0'|'Public domain';
export function validProviderLicense(provider:string,license:unknown):license is ProviderLicense{return license==='CC0'||(provider==='wikimedia'&&license==='Public domain');}

export type ProviderArtwork = {
  objectId:number|string; title:string; artist:string; date:string;
  license:ProviderLicense; sourceUrl:string; image:string; preview:string;
};
export type ExcludedArtwork = {objectId:number|string;title?:string;reason:'not_found'|'not_public_domain'|'missing_primary_image'|'unsupported_image_url'};
export type DiscoveryPage = {total:number;page:number;items:ProviderArtwork[];failures:{objectId:number|string;message:string}[];excluded:ExcludedArtwork[];inspected:number;nextPage:number|null};
export type DiscoveryResult = {pages:DiscoveryPage[];result:DiscoveryPage};
export interface ArtworkProvider {
  searchAvailable(query:string,page?:number,paintings?:boolean,maxPages?:number):Promise<DiscoveryResult>;
  preview(id:number|string):Promise<Buffer>;
  download(id:number|string):Promise<{artwork:ProviderArtwork;bytes:Buffer}>;
  testConnection():Promise<void>;
}
export type RegisteredProvider = {gateway:ProviderGateway;client:ArtworkProvider};
export class ProviderRegistry {
  private readonly entries=new Map<string,RegisteredProvider>();
  register(entry:RegisteredProvider){
    const id=entry.gateway.id;
    if(this.entries.has(id))throw new Error('Duplicate provider ID');
    this.entries.set(id,entry);
  }
  get(id:string):RegisteredProvider|null{return this.entries.get(id)??null;}
  list(){return [...this.entries.values()].map(entry=>entry.gateway.status());}
}

export type SearchTarget = { providerId:string; page:number };
export type MultiSearchRequest = { query:string; scope:'all'|'paintings'; targets:SearchTarget[] };
export type ProviderSearchResult = SearchTarget & ({search:DiscoveryResult;error?:never}|{error:string;search?:never});
export type MultiSearchResult = {results:ProviderSearchResult[]};
export type SourcedArtwork = ProviderArtwork & {providerId:string};
export function interleaveResults(results:ProviderSearchResult[]):SourcedArtwork[]{
  const groups=results.map(r=>r.search?.result.items.map(item=>({...item,providerId:r.providerId}))??[]);
  const items:SourcedArtwork[]=[];
  const seen=new Set<string>();
  for(let i=0;i<Math.max(0,...groups.map(g=>g.length));i++){
    for(const group of groups){
      const item=group[i];if(!item)continue;
      const key=item.providerId+':'+item.objectId;
      if(!seen.has(key)){seen.add(key);items.push(item);}
    }
  }
  return items;
}

export function validProviderId(provider:string,id:unknown):boolean{
  return provider==='smithsonian'?typeof id==='string'&&/^edanmdm:[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(id)&&!id.includes('..'):typeof id==='number'&&Number.isSafeInteger(id)&&id>0;
}

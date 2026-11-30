import type { ProviderGateway } from './provider-gateway.ts';

export type ProviderArtwork = {
  objectId:number; title:string; artist:string; date:string;
  license:'CC0'; sourceUrl:string; image:string; preview:string;
};
export type ExcludedArtwork = {objectId:number;title?:string;reason:'not_found'|'not_public_domain'|'missing_primary_image'|'unsupported_image_url'};
export type DiscoveryPage = {total:number;page:number;items:ProviderArtwork[];failures:{objectId:number;message:string}[];excluded:ExcludedArtwork[];inspected:number;nextPage:number|null};
export type DiscoveryResult = {pages:DiscoveryPage[];result:DiscoveryPage};
export interface ArtworkProvider {
  searchAvailable(query:string,page?:number,paintings?:boolean,maxPages?:number):Promise<DiscoveryResult>;
  preview(id:number):Promise<Buffer>;
  download(id:number):Promise<{artwork:ProviderArtwork;bytes:Buffer}>;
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

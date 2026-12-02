import { interleaveResults, type ProviderSearchResult, type SearchTarget, type SourcedArtwork } from './providers.ts';

export type SourceCursor = {
  providerId:string;
  nextPage:number|null;
  retryPage:number|null;
  warning:string|null;
  responded:boolean;
};
export type DiscoveryFeed = {
  items:SourcedArtwork[];
  sources:SourceCursor[];
};

export function createFeed(providerIds:string[]):DiscoveryFeed {
  return {items:[],sources:providerIds.map(providerId=>({providerId,nextPage:0,retryPage:null,warning:null,responded:false}))};
}

/** Append only new provider/object identities. Never reorder or remove displayed artwork. */
export function appendResults(feed:DiscoveryFeed,results:ProviderSearchResult[]):DiscoveryFeed {
  const known=new Set(feed.sources.map(s=>s.providerId));
  const accepted=results.filter(r=>known.has(r.providerId));
  const seen=new Set(feed.items.map(a=>a.providerId+':'+a.objectId));
  // Remove already displayed objects before interleaving, so duplicates do not consume a turn.
  const newGroups:ProviderSearchResult[]=accepted.map(response=>{
    if(!response.search)return response;
    return {...response,search:{...response.search,result:{...response.search.result,items:response.search.result.items.filter(a=>!seen.has(response.providerId+':'+a.objectId))}}};
  });
  const fresh=interleaveResults(newGroups);
  const bySource=new Map(accepted.map(r=>[r.providerId,r]));
  return {
    items:[...feed.items,...fresh],
    sources:feed.sources.map(source=>{
      const response=bySource.get(source.providerId);
      if(!response)return source;
      if(!response.search)return {...source,nextPage:null,retryPage:response.page,warning:response.error};
      const failed=response.search.pages.reduce((n,p)=>n+p.failures.length,0);
      const next=response.search.result.nextPage;
      return {
        providerId:source.providerId,responded:true,
        nextPage:failed?null:next!==null&&next<=832?next:null,
        retryPage:failed?response.page:null,
        warning:failed?failed+' object request'+(failed===1?'':'s')+' failed; retry to recover missing artwork.':null
      };
    })
  };
}

export function nextTargets(feed:DiscoveryFeed):SearchTarget[]{
  return feed.sources.flatMap(source=>source.nextPage===null?[]:[{providerId:source.providerId,page:source.nextPage}]);
}
export function retryTargets(feed:DiscoveryFeed):SearchTarget[]{
  return feed.sources.flatMap(source=>source.retryPage===null?[]:[{providerId:source.providerId,page:source.retryPage}]);
}

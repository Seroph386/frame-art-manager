import Fastify from 'fastify';
import sharp from 'sharp';
import type {Library} from './library.ts';
import {PRESETS} from './preparation.ts';

const ASSET_ID=/^[0-9a-f]{64}$/;
const GROUP_ID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
class QueryError extends Error {}
function queryFields(input:unknown,allowed:string[]){
  const q=input as Record<string,unknown>;
  if(!q||typeof q!=='object'||Object.keys(q).some(k=>!allowed.includes(k)||typeof q[k]!=='string'))throw new QueryError('Invalid query parameters');
  return q as Record<string,string|undefined>;
}
function integer(value:string|undefined,min:number,max:number){
  if(value===undefined)return undefined;
  if(!/^\d{1,5}$/.test(value)||Number(value)<min||Number(value)>max)throw new QueryError('Invalid numeric filter');
  return Number(value);
}
function pagination(q:Record<string,string|undefined>,pattern:RegExp){
  if(q.cursor!==undefined&&!pattern.test(q.cursor))throw new QueryError('Invalid cursor');
  return {after:q.cursor??'',limit:integer(q.limit,1,100)??30};
}
function assetQuery(input:unknown,collection?:string){
  const q=queryFields(input,['cursor','limit','width','height','profile','collection']);
  const id=collection??q.collection;
  if((collection&&q.collection!==undefined)||id!==undefined&&!GROUP_ID.test(id))throw new QueryError('Invalid collection filter');
  const preset=PRESETS.find(p=>p.id===q.profile);
  if(q.profile!==undefined&&q.profile!=='custom'&&!preset)throw new QueryError('Unknown output profile');
  const width=integer(q.width,64,4096),height=integer(q.height,64,4096);
  if(preset&&((width!==undefined&&width!==preset.width)||(height!==undefined&&height!==preset.height)))throw new QueryError('Conflicting profile and resolution filters');
  return {...pagination(q,ASSET_ID),collection:id,width:preset?.width??width,height:preset?.height??height,profile:q.profile};
}

/** Separate read-only HTTP origin. Bind only to loopback; terminate TLS in a trusted local proxy. */
export function createAssetServer(library:Library){
  const app=Fastify({logger:false,bodyLimit:1024,requestTimeout:15000,connectionTimeout:15000,keepAliveTimeout:5000,exposeHeadRoutes:false});
  let windowStart=Date.now(),requests=0,thumbnails=0,active=0;
  app.addHook('onRequest',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer').header('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
    const now=Date.now();
    if(now-windowStart>=60000){windowStart=now;requests=0;}
    if(++requests>120)return reply.header('Retry-After',String(Math.max(1,Math.ceil((windowStart+60000-now)/1000)))).code(429).send({error:'Asset service request limit reached'});
    if(req.headers.origin)return reply.code(403).send({error:'Cross-origin requests are not supported'});
    if(!library.assetTokens.accepts(req.headers.authorization))return reply.header('WWW-Authenticate','Bearer realm="Frame Art Manager"').code(401).send({error:'Valid asset token required'});
    if(req.method!=='GET')return reply.code(405).send({error:'Read-only asset service'});
    if(active>=8)return reply.header('Retry-After','1').code(429).send({error:'Asset service busy'});
    active++;let released=false;
    const release=()=>{if(!released){released=true;active--;}};
    reply.raw.once('finish',release);reply.raw.once('close',release);
  });
  app.setErrorHandler((error,_req,reply)=>{
    if(error instanceof QueryError)return reply.code(400).send({error:error.message});
    return reply.code(500).send({error:'Asset unavailable or integrity check failed'});
  });
  app.setNotFoundHandler((_req,reply)=>reply.code(404).send({error:'Not found'}));
  app.get('/api/v1/collections',async req=>{
    const q=queryFields(req.query,['cursor','limit']);
    const {after,limit}=pagination(q,GROUP_ID);
    return library.approvedCollections(after,limit);
  });
  app.get('/api/v1/assets',async req=>library.approvedAssets(assetQuery(req.query)));
  app.get<{Params:{id:string}}>('/api/v1/collections/:id/assets',async req=>library.approvedAssets(assetQuery(req.query,req.params.id)));
  app.get<{Params:{id:string}}>('/api/v1/assets/:id',async(req,reply)=>{
    queryFields(req.query,[]);
    const asset=library.approvedAsset(req.params.id);
    return asset??reply.code(404).send({error:'Asset not found'});
  });
  app.get<{Params:{id:string}}>('/api/v1/assets/:id/image',async(req,reply)=>{
    queryFields(req.query,[]);
    const result=library.approvedImage(req.params.id);
    if(!result)return reply.code(404).send({error:'Asset not found'});
    return reply.type('image/jpeg').header('ETag','"'+result.asset.sha256+'"').send(result.bytes);
  });
  app.get<{Params:{id:string}}>('/api/v1/assets/:id/thumbnail',async(req,reply)=>{
    queryFields(req.query,[]);
    if(thumbnails>=2)return reply.header('Retry-After','1').code(429).send({error:'Thumbnail service busy'});
    const result=library.approvedImage(req.params.id);
    if(!result)return reply.code(404).send({error:'Asset not found'});
    thumbnails++;
    try{
      const bytes=await sharp(result.bytes,{limitInputPixels:16_777_216,failOn:'warning'}).resize({width:512,height:512,fit:'inside',withoutEnlargement:true}).jpeg({quality:80}).toBuffer();
      // Approval and token can change while asynchronous rendering is underway.
      if(!library.assetTokens.accepts(req.headers.authorization))return reply.code(401).send({error:'Valid asset token required'});
      if(!library.approvedAsset(req.params.id))return reply.code(404).send({error:'Asset not found'});
      return reply.type('image/jpeg').send(bytes);
    }finally{thumbnails--;}
  });
  return app;
}

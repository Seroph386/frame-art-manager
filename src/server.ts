import Fastify from 'fastify';
import {Readable} from 'node:stream';
import {BackupError,listBackups,createManagedBackup,managedBundle,verifyBackup} from './backup.ts';
import {previewMerge,mergeBackup} from './backup-merge.ts';
import {BACKUP_MEDIA,exportArchive,importArchive} from './backup-archive.ts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Library, LibraryError, MAX_BYTES, validateImage } from './library.ts';
import { deploymentConfig, adminRequestAllowed, adminAuthenticated, type AdminAccess } from './deployment.ts';
import { AssetAccessError } from './asset-tokens.ts';
import { createAssetServer } from './asset-server.ts';
import { ChicagoClient } from './chicago.ts';
import { ClevelandClient } from './cleveland.ts';
import { WikimediaClient } from './wikimedia.ts';
import { SmithsonianClient } from './smithsonian.ts';
import { ProviderCredentials, smithsonianCredential } from './provider-credentials.ts';
import { CHICAGO_POLICY, CLEVELAND_POLICY, SMITHSONIAN_POLICY, WIKIMEDIA_POLICY, ProviderError, withPreviewSignal } from './provider-gateway.ts';
import { MetClient, MetError } from './met.ts';
import { ProviderRegistry, validProviderId, type SearchTarget, type ProviderSearchResult } from './providers.ts';
import { CollectionError } from './collections.ts';
import { PreparationError, PRESETS, DEFAULT_RECIPE, TARGET_BYTES } from './preparation.ts';

const defaultDist = fileURLToPath(new URL('../dist/', import.meta.url));
export function createServer(library: Library, museum = new MetClient(fetch, library.provider.request), dist = defaultDist, registry?:ProviderRegistry, access:AdminAccess={origins:[]}, smithsonianKey:()=>string|null=()=>null) {
  const providers=registry??new ProviderRegistry();
  if(!providers.get('met'))providers.register({gateway:library.provider,client:museum});
  if(!registry){const gateway=library.createProviderGateway(CHICAGO_POLICY);providers.register({gateway,client:new ChicagoClient(()=>gateway.contact(),gateway.request,fetch,gateway.cachedMetadata)});}
  if(!registry){const gateway=library.createProviderGateway(CLEVELAND_POLICY);providers.register({gateway,client:new ClevelandClient(gateway.request,fetch,gateway.cachedMetadata)});}
  const credentials=registry?null:new ProviderCredentials(library.root,smithsonianKey);
  if(credentials){const gateway=library.createProviderGateway(SMITHSONIAN_POLICY,credentials.get,credentials.source);providers.register({gateway,client:new SmithsonianClient(credentials.get,gateway.request,fetch,gateway.cachedMetadata)});}
  if(!registry){const gateway=library.createProviderGateway(WIKIMEDIA_POLICY);providers.register({gateway,client:new WikimediaClient(gateway.request,fetch,gateway.cachedMetadata)});}
  function provider(id:string){const entry=providers.get(id);if(!entry)throw new ProviderError('Unknown artwork provider');return entry;}
  const app = Fastify({ bodyLimit: MAX_BYTES, logger: false });
  let authWindow=Date.now(),authFailures=0;
  let backupBusy=false,activeOperations=0;
  // Track actual handler execution, not socket/response lifecycle. A disconnected
  // client must not release a still-running import or upstream provider operation.
  app.addHook('onRoute',route=>{
    if(route.url.startsWith('/api/backups'))return;
    const handler=route.handler;
    route.handler=async function(req,reply){
      const mutates=!['GET','HEAD','OPTIONS'].includes(req.method)||route.url.startsWith('/api/discover');
      if(!mutates)return handler.call(this,req,reply);
      activeOperations++;
      try{return await handler.call(this,req,reply);}finally{activeOperations--;}
    };
  });
  app.addHook('onRequest', async (req, reply) => {
    const host = req.headers.host ?? '';
    const origin = req.headers.origin;
    if (!adminRequestAllowed(access,host,origin,req.method,req.headers['sec-fetch-site'] as string|undefined)) return reply.code(403).send({error:'Untrusted administration host or origin'});
    // Minimal health response contains no library data and needs no credentials.
    if(req.method==='GET'&&req.url==='/healthz')return reply.header('Cache-Control','no-store').send({status:'ok'});
    if(access.credential){
      const now=Date.now();
      if(now-authWindow>=60000){authWindow=now;authFailures=0;}
      if(authFailures>=30)return reply.header('Retry-After',String(Math.max(1,Math.ceil((authWindow+60000-now)/1000)))).header('Cache-Control','no-store').code(429).send({error:'Administration authentication temporarily limited'});
      if(!adminAuthenticated(access,req.headers.authorization)){
        authFailures++;
        return reply.header('WWW-Authenticate','Basic realm="Frame Art Manager", charset="UTF-8"').header('Cache-Control','no-store').code(401).send({error:'Administration credentials required'});
      }
    }
    reply.header('Cache-Control','no-store');
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer')
      .header('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  });
  app.get('/healthz',async()=>({status:'ok'}));
  app.addContentTypeParser(BACKUP_MEDIA,(_req,payload,done)=>done(null,payload));
  app.addContentTypeParser(['image/png', 'image/jpeg', 'application/octet-stream'], { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof LibraryError || error instanceof PreparationError || error instanceof CollectionError) return reply.code(400).send({ error: error.message });
    if (error instanceof BackupError) return reply.code(400).send({error:error.message});
    if (error instanceof AssetAccessError) return reply.code(400).send({ error: error.message });
    if (error instanceof ProviderError) return reply.code(400).send({ error: error.message });
    if (error instanceof MetError) return reply.code(502).send({ error: error.message });
    const candidate = typeof error === 'object' && error !== null && 'statusCode' in error ? error.statusCode : undefined;
    const status = typeof candidate === 'number' && candidate >= 400 && candidate < 500 ? candidate : 500;
    if (status === 500) console.error(error);
    return reply.code(status).send({ error: status === 500 ? 'Unexpected server error' : error instanceof Error ? error.message : 'Invalid request' });
  });
  app.get('/api/backups',async()=>({items:listBackups(library.root)}));
  app.post('/api/backups',async(_req,reply)=>{
    if(backupBusy||activeOperations>0)return reply.code(409).send({error:'Finish other library operations before creating a backup'});
    backupBusy=true;
    try{return reply.code(201).send(createManagedBackup(library.root));}finally{backupBusy=false;}
  });
  app.post('/api/backups/upload',async(req,reply)=>{
    if(backupBusy)return reply.code(409).send({error:'Another backup operation is running'});
    if(req.headers['content-type']!==BACKUP_MEDIA||!(req.body instanceof Readable))return reply.code(400).send({error:'Choose a Frame Art Manager backup file'});
    backupBusy=true;
    try{return reply.code(201).send(await importArchive(library.root,req.body));}
    catch(e){return reply.code(400).send({error:e instanceof BackupError?e.message:'Invalid or incomplete backup file'});}
    finally{backupBusy=false;}
  });
  app.get<{Params:{id:string}}>('/api/backups/:id/download',async(req,reply)=>{
    if(backupBusy)return reply.code(409).send({error:'Another backup operation is running'});
    const archive=exportArchive(managedBundle(library.root,req.params.id));
    return reply.type(BACKUP_MEDIA).header('Content-Disposition','attachment; filename="'+req.params.id+'.fam-backup"').header('Content-Length',String(archive.bytes)).send(Readable.from(archive.stream));
  });
  app.post<{Params:{id:string}}>('/api/backups/:id/verify',async req=>verifyBackup(managedBundle(library.root,req.params.id)));
  app.post<{Params:{id:string}}>('/api/backups/:id/preview',async(req,reply)=>{
    if(backupBusy||activeOperations>0)return reply.code(409).send({error:'Finish other library operations before reviewing restore'});
    return previewMerge(library.root,managedBundle(library.root,req.params.id));
  });
  app.post<{Params:{id:string};Body:unknown}>('/api/backups/:id/restore',{bodyLimit:32*1024*1024},async(req,reply)=>{
    if(backupBusy||activeOperations>0)return reply.code(409).send({error:'Finish other library operations before restoring'});
    backupBusy=true;
    try{return mergeBackup(library.root,managedBundle(library.root,req.params.id),req.body);}
    finally{backupBusy=false;}
  });
  app.get('/api/asset-tokens',async(_req,reply)=>reply.header('Cache-Control','no-store').send({items:library.assetTokens.list()}));
  app.post<{Body:unknown}>('/api/asset-tokens',{bodyLimit:1024},async(req,reply)=>reply.header('Cache-Control','no-store').code(201).send(library.assetTokens.create(req.body)));
  app.delete<{Params:{id:string}}>('/api/asset-tokens/:id',async(req,reply)=>reply.header('Cache-Control','no-store').send(library.assetTokens.revoke(req.params.id)));
  app.get('/api/providers', async (_req,reply) => reply.header('Cache-Control','no-store').send({items:providers.list()}));
  app.put<{Params:{provider:string};Body:unknown}>('/api/providers/:provider', {bodyLimit:4096}, async req=>provider(req.params.provider).gateway.update(req.body));
  app.put<{Params:{provider:string};Body:unknown}>('/api/providers/:provider/credential', {bodyLimit:1024}, async (req,reply)=>{
    if(req.params.provider!=='smithsonian'||!credentials)return reply.code(404).send({error:'No managed credential for this provider'});
    const host=req.headers.host??'',origin=req.headers.origin;
    const local=/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host);
    if(!local&&(!access.credential||origin!=='https://'+host||!access.origins.includes(origin)))return reply.code(403).send({error:'Configure keys from localhost or an authenticated HTTPS administration origin'});
    const gateway=provider(req.params.provider).gateway,status=gateway.status();
    if(status.queued||status.settings.enabled&&status.configured)return reply.code(409).send({error:'Disable the provider and finish pending requests before changing its API key'});
    const key=(req.body as {key?:unknown}|null)?.key;
    if(key===''&&status.settings.enabled)return reply.code(409).send({error:'Disable the provider before removing its API key'});
    if(key==='')credentials.remove();else credentials.save(req.body);
    return gateway.credentialChanged();
  });
  app.put<{Params:{provider:string};Body:unknown}>('/api/providers/:provider/contact', {bodyLimit:1024}, async req=>provider(req.params.provider).gateway.configureContact(req.body));
  app.put<{Params:{provider:string};Body:unknown}>('/api/providers/:provider/cache', {bodyLimit:1024}, async req=>provider(req.params.provider).gateway.configureCache(req.body));
  app.delete<{Params:{provider:string}}>('/api/providers/:provider/cache', async req=>provider(req.params.provider).gateway.clearCache());
  app.post<{Params:{provider:string}}>('/api/providers/:provider/resume', async req=>provider(req.params.provider).gateway.resume());
  app.post<{Params:{provider:string}}>('/api/providers/:provider/test', async req=>{const p=provider(req.params.provider);p.gateway.assertEnabled();await p.client.testConnection();return p.gateway.status();});
  app.get('/api/artwork', async () => ({ items: library.list(), savedMetIds: library.metIds(), providerImports:library.providerImports() }));
  app.get<{ Params: { id: string } }>('/api/artwork/:id/original', async (req, reply) => {
    const item = library.original(req.params.id);
    if (!item) return reply.code(404).send({ error: 'Artwork not found' });
    return reply.type(item.artwork.format === 'PNG' ? 'image/png' : 'image/jpeg').send(item.bytes);
  });
  let multiSearchRunning=false;
  app.post<{Body:unknown}>('/api/discover/search', {bodyLimit:4096}, async (req,reply)=>{
    const body=req.body as {query?:unknown;scope?:unknown;targets?:unknown}|null;
    if(!body||typeof body.query!=='string'||!body.query.trim()||body.query.length>200||
      (body.scope!=='all'&&body.scope!=='paintings')||!Array.isArray(body.targets)||body.targets.length<1||body.targets.length>8)
      return reply.code(400).send({error:'Select one to eight providers and enter a valid search'});
    const query=body.query.trim(),paintings=body.scope==='paintings';
    const targets:SearchTarget[]=[];const seen=new Set<string>();
    for(const value of body.targets){
      if(!value||typeof value!=='object'||typeof value.providerId!=='string'||!providers.get(value.providerId)||seen.has(value.providerId)||
        !Number.isInteger(value.page)||value.page<0||value.page>832)
        return reply.code(400).send({error:'Invalid or duplicate provider search target'});
      seen.add(value.providerId);targets.push({providerId:value.providerId,page:value.page});
    }
    if(multiSearchRunning)return reply.code(429).send({error:'Another discovery search is running; try again when it finishes'});
    multiSearchRunning=true;
    try{
      const results:ProviderSearchResult[]=new Array(targets.length);
      let cursor=0;
      async function runTarget(target:SearchTarget):Promise<ProviderSearchResult>{
        const p=provider(target.providerId);
        try{
          p.gateway.assertEnabled();
          const search=await p.client.searchAvailable(query,target.page,paintings,3);
          return {...target,search};
        }catch(error){
          return {...target,error:error instanceof ProviderError||error instanceof MetError?error.message:'Museum request failed'};
        }
      }
      // Bound concurrent adapter searches independently of the selected source count.
      await Promise.all(Array.from({length:Math.min(3,targets.length)},async()=>{
        for(;;){const index=cursor++;if(index>=targets.length)return;results[index]=await runTarget(targets[index]);}
      }));
      return reply.header('Cache-Control','no-store').send({results});
    }finally{multiSearchRunning=false;}
  });
  app.get<{ Querystring: { q?: string; page?: string; scope?: string; provider?:string } }>('/api/discover', async (req, reply) => {
    const { q, page = '0', scope = 'paintings', provider:providerId='met' } = req.query;
    if (typeof q !== 'string' || !q.trim() || q.length > 200 || !/^\d{1,3}$/.test(page) || Number(page) > 832 || !['all', 'paintings'].includes(scope)) {
      return reply.code(400).send({ error: 'Invalid search parameters' });
    }
    const p=provider(providerId);p.gateway.assertEnabled();
    try { return await p.client.searchAvailable(q, Number(page), scope === 'paintings', 3); }
    catch (error) { return reply.code(502).send({ error: error instanceof MetError ? error.message : 'Museum request failed' }); }
  });
  const pendingImports=new Map<string,Promise<Awaited<ReturnType<Library['add']>>>>();
  app.post<{ Params: { id: string };Querystring:{provider?:string} }>('/api/discover/:id/save', async (req, reply) => {
    const providerId=req.query.provider??'met';const p=provider(providerId);
    const id=providerId==='smithsonian'?req.params.id:Number(req.params.id);
    if((providerId!=='smithsonian'&&!/^\d+$/.test(req.params.id))||!validProviderId(providerId,id))return reply.code(400).send({error:'Invalid object ID'});
    const saved = library.savedProvider(providerId,id);
    if (saved) return saved;
    p.gateway.assertEnabled();
    const key=providerId+':'+id;
    let work=pendingImports.get(key);
    if(!work){
      if(pendingImports.size>=32)return reply.code(429).send({error:'Too many artwork imports in progress'});
      work=(async()=>{
        let result;
        try {result=await p.client.download(id);}
        catch(error){throw new MetError(error instanceof MetError?error.message:'Museum download failed');}
        const {artwork,bytes}=result;
        if(artwork.objectId!==id)throw new MetError('Museum response ID mismatch');
        return library.add(bytes,{title:artwork.title,artist:artwork.artist,license:artwork.license,source:providerId},artwork);
      })().finally(()=>pendingImports.delete(key));
      pendingImports.set(key,work);
    }
    return work;
  });
  app.get<{ Params:{id:string};Querystring:{provider?:string} }>('/api/discover/:id/preview', async (req,reply)=>{
    const providerId=req.query.provider??'met';const p=provider(providerId);
    const id=providerId==='smithsonian'?req.params.id:Number(req.params.id);
    if((providerId!=='smithsonian'&&!/^\d+$/.test(req.params.id))||!validProviderId(providerId,id))return reply.code(400).send({error:'Invalid object ID'});
    // A saved original is already local and checksum-verified; do not call the museum again.
    const local=library.savedProviderOriginal(providerId,id);
    if(local)return reply.header('Cache-Control','no-store').type(local.artwork.format==='PNG'?'image/png':'image/jpeg').send(local.bytes);
    p.gateway.assertEnabled();
    const controller=new AbortController();
    const disconnect=()=>{if(!reply.raw.writableEnded)controller.abort();};
    reply.raw.once('close',disconnect);
    let bytes:Buffer;
    try{if(reply.raw.destroyed)controller.abort();bytes=await withPreviewSignal(controller.signal,()=>p.client.preview(id));}
    finally{reply.raw.off('close',disconnect);}
    const info=await validateImage(bytes);
    return reply.header('Cache-Control','no-store').type(info.format==='PNG'?'image/png':'image/jpeg').send(bytes);
  });
  app.post<{ Querystring: { title?: string; artist?: string; source?: string; license?: string; decorative?: string }; Body: Buffer }>('/api/import', async (req, reply) => {
    const { title, artist = '', source = 'personal', license = '', decorative } = req.query;
    if (decorative !== 'yes' || !Buffer.isBuffer(req.body) || typeof title !== 'string' || typeof artist !== 'string' || typeof license !== 'string' || (source !== 'personal' && source !== 'generated')) {
      return reply.code(400).send({ error: 'Select a decorative image and complete its metadata' });
    }
    return library.add(req.body, { title, artist, source, license });
  });
  app.get('/api/collections', async () => ({ items: library.collections.list() }));
  app.post<{ Body: unknown }>('/api/collections', { bodyLimit: 8192 }, async req => library.collections.create(req.body));
  app.get<{ Params: { id: string } }>('/api/collections/:id', async req => library.collections.get(req.params.id));
  app.put<{ Params: { id: string }; Body: unknown }>('/api/collections/:id', { bodyLimit: 8192 }, async req => library.collections.update(req.params.id, req.body));
  app.delete<{ Params: { id: string } }>('/api/collections/:id', async req => library.collections.remove(req.params.id));
  app.post<{ Params: { id: string }; Body: unknown }>('/api/collections/:id/members', { bodyLimit: 700000 }, async req => library.collections.changeMembers(req.params.id, req.body));
  app.get<{ Params: { id: string } }>('/api/collections/:id/assets', async (req, reply) => reply.header('Cache-Control','no-store').send({ items: library.collectionAssets(req.params.id) }));
  app.get('/api/preparation/profiles', async () => ({ presets: PRESETS, defaults: DEFAULT_RECIPE, maxBytes: TARGET_BYTES }));
  app.get<{ Params: { id: string } }>('/api/artwork/:id/derivatives', async req => ({ items: library.derivatives(req.params.id) }));
  app.post<{ Params: { id: string }; Body: unknown }>('/api/artwork/:id/prepare/preview', { bodyLimit: 4096 }, async (req, reply) => {
    const preview = await library.preview(req.params.id, req.body);
    return reply.header('Cache-Control', 'no-store').header('X-Preparation-Metadata', JSON.stringify(preview.details)).type('image/jpeg').send(preview.bytes);
  });
  app.post<{ Params: { id: string }; Body: { recipe?: unknown; sha256?: string } }>('/api/artwork/:id/prepare', { bodyLimit: 4096 }, async req => library.prepare(req.params.id, req.body?.recipe, req.body?.sha256));
  app.delete<{ Params: { id: string } }>('/api/derivatives/:id', async req => library.deleteDraft(req.params.id));
  app.get<{ Params: { id: string } }>('/api/derivatives/:id/preview', async (req, reply) => {
    const result = library.preparedImage(req.params.id);
    if (!result) return reply.code(404).send({ error: 'Derivative not found' });
    return reply.header('Cache-Control', 'no-store').type('image/jpeg').send(result.bytes);
  });
  app.post<{ Params: { id: string }; Body: { approved?: boolean } }>('/api/derivatives/:id/approval', { bodyLimit: 1024 }, async (req, reply) => {
    if (typeof req.body?.approved !== 'boolean') return reply.code(400).send({ error: 'Approval must be explicit' });
    return library.approve(req.params.id, req.body.approved);
  });
  app.get<{ Params: { id: string } }>('/api/derivatives/:id/download', async (req, reply) => {
    const result = library.preparedImage(req.params.id);
    if (!result) return reply.code(404).send({ error: 'Derivative not found' });
    if (!result.item.approved) return reply.code(403).send({ error: 'Approve artwork before export' });
    return reply.header('Cache-Control', 'no-store').header('Content-Disposition', 'attachment; filename="artwork-' + result.item.id + '.jpg"').type('image/jpeg').send(result.bytes);
  });
  app.get('/', async (_req, reply) => {
    try { return reply.type('text/html; charset=utf-8').send(await readFile(join(dist, 'index.html'))); }
    catch { return reply.code(503).send({ error: 'Run npm run build before starting the application' }); }
  });
  app.get<{ Params: { file: string } }>('/assets/:file', async (req, reply) => {
    const file = req.params.file;
    if (!/^[a-zA-Z0-9_-]+\.(js|css)$/.test(file)) return reply.code(404).send();
    try { return reply.type(file.endsWith('.js') ? 'application/javascript' : 'text/css').send(await readFile(join(dist, 'assets', file))); }
    catch { return reply.code(404).send(); }
  });
  app.addHook('onClose', async () => library.close());
  return app;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  // Validate deployment configuration before opening any library files.
  const config=deploymentConfig(process.env);
  const smithsonianKey=smithsonianCredential();
  const library = new Library(process.env.FRAME_ART_LIBRARY ?? fileURLToPath(new URL('../data-ts/', import.meta.url)));
  const server = createServer(library,undefined,undefined,undefined,config.access,smithsonianKey);
  const assets=config.assetPort!==null?createAssetServer(library):null;
  let closing=false;
  async function shutdown(){
    if(closing)return;closing=true;
    try{if(assets)await assets.close();}finally{await server.close();}
  }
  try {
    await server.listen({ host: config.adminHost, port: config.adminPort });
    console.log('Administration: '+server.listeningOrigin);
    if(assets&&config.assetPort!==null){await assets.listen({host:config.assetHost,port:config.assetPort});console.log('Read-only assets: '+assets.listeningOrigin);}
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void shutdown().catch(()=>{process.exitCode=1;}); });
  } catch (error) { console.error(error); await shutdown(); process.exitCode = 1; }
}

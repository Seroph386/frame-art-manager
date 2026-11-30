import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MET_POLICY, CHICAGO_POLICY, CLEVELAND_POLICY, PROVIDER_SCHEMA, ProviderGateway, withPreviewSignal } from '../src/provider-gateway.ts';
import { MetClient, MetError } from '../src/met.ts';
import { Library } from '../src/library.ts';
import { createServer } from '../src/server.ts';
import sharp from 'sharp';

const metadata=(id:number)=>({url:'https://collectionapi.metmuseum.org/public/collection/v1/objects/'+id,kind:'metadata' as const});
const image={url:'https://images.metmuseum.org/example.jpg',kind:'preview' as const};
function setup(){
  const db=new DatabaseSync(':memory:');db.exec(PROVIDER_SCHEMA);
  let now=1_800_000_000_000;
  const clock={now:()=>now,sleep:async(ms:number)=>{now+=ms;}};
  const gateway=new ProviderGateway(db,MET_POLICY,clock);
  return {db,gateway,clock,advance:(ms:number)=>{now+=ms;}};
}
test('shared rate gateway serializes requests, coalesces cached metadata and tracks image budget',async t=>{
  const {db,gateway,clock}=setup();t.after(()=>db.close());
  const starts:number[]=[];
  const send=async()=>{starts.push(clock.now());return Buffer.from('ok');};
  await Promise.all([gateway.request(metadata(1),send),gateway.request(metadata(1),send),gateway.request(metadata(2),send)]);
  assert.equal(starts.length,2);assert.ok(starts[1]-starts[0]>=MET_POLICY.minIntervalMs);
  await gateway.request(metadata(1),send);
  assert.equal(gateway.status().cacheHits,2);
  await gateway.request(image,send);
  await gateway.request({...image,url:'https://images.metmuseum.org/next.jpg'},send);
  assert.ok(starts[3]-starts[2]>=MET_POLICY.imageIntervalMs);
  assert.equal(gateway.status().usage.daily,4);
  assert.equal(gateway.status().usage.imagesMinute,2);
  assert.equal(gateway.status().usage.imageBytes,4);
  await assert.rejects(gateway.request({url:'https://evil.example/file',kind:'preview'},send),/Untrusted/);
  assert.equal(starts.length,4);
});
test('budgets, disablement and settings persist and cannot be raised above ceilings',async t=>{
  const {db,gateway,clock,advance}=setup();t.after(()=>db.close());
  const send=async()=>Buffer.from('ok');
  assert.throws(()=>gateway.update({...gateway.settings(),perMinute:MET_POLICY.ceilings.perMinute+1}),/ceilings/);
  gateway.update({enabled:true,perMinute:2,perDay:3,imagesPerMinute:1});
  await gateway.request(image,send);
  await assert.rejects(gateway.request({...image,url:'https://images.metmuseum.org/next.jpg'},send),/Image request budget/);
  await gateway.request(metadata(1),send);
  await assert.rejects(gateway.request(metadata(2),send),/Minute provider budget/);
  advance(60_000);
  await gateway.request(metadata(2),send);
  const reopened=new ProviderGateway(db,MET_POLICY,clock);
  assert.equal(reopened.status().usage.daily,3);
  await assert.rejects(reopened.request(metadata(3),send),/Daily provider budget/);
  reopened.update({...reopened.settings(),enabled:false});
  await assert.rejects(reopened.request(metadata(1),send),/disabled/);
  assert.equal(gateway.settings().enabled,false);
  reopened.update({...reopened.settings(),enabled:true});advance(86_400_000);
  await reopened.request(metadata(3),send);
  assert.equal(reopened.status().usage.daily,1);
});
test('403 pauses and 429 cooldown survives gateway recreation; resume cannot bypass cooldown',async t=>{
  const {db,gateway,clock,advance}=setup();t.after(()=>db.close());
  const ok=async()=>Buffer.from('ok');
  await assert.rejects(gateway.request(metadata(1),async()=>{throw new MetError('Forbidden',403);}),/Forbidden/);
  const reopened=new ProviderGateway(db,MET_POLICY,clock);
  assert.equal(reopened.status().blocked,true);
  await assert.rejects(reopened.request(metadata(2),ok),/paused/);
  reopened.resume();
  await assert.rejects(reopened.request(metadata(2),async()=>{throw new MetError('Too many',429,'120');}),/Too many/);
  const until=reopened.status().cooldownUntil;assert.ok(until>=clock.now()+120000);
  reopened.resume();
  await assert.rejects(reopened.request(metadata(3),ok),/cooling down/);
  advance(120000);await reopened.request(metadata(3),ok);
  assert.equal(reopened.status().usage.daily,3);
});
test('Met adapter routes metadata, preview and fresh import rights checks through the gateway',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  let allowed=true;let objects=0;let images=0;
  const met=new MetClient(async url=>{
    if(String(url).startsWith('https://images.metmuseum.org/')){images++;return new Response('image bytes');}
    objects++;return Response.json({objectID:1,isPublicDomain:allowed,primaryImage:image.url});
  },gateway.request);
  await met.preview(1);await met.preview(1);
  assert.equal(objects,1);assert.equal(images,1);
  allowed=false;
  await assert.rejects(met.download(1),/No verified public-domain/);
  assert.equal(objects,2);assert.equal(images,1);
  await assert.rejects(met.preview(1),/No verified public-domain/);
});
test('settings API, same-origin preview, local deduplication and disabled discovery',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'provider-settings-'));
  const lib=new Library(root);
  const png=await sharp({create:{width:16,height:16,channels:3,background:'blue'}}).png().toBuffer();
  let calls=0;
  const museum=new MetClient(async url=>{
    calls++;
    if(String(url).startsWith('https://images.metmuseum.org/'))return new Response(new Uint8Array(png));
    if(String(url).includes('/search?'))return Response.json({total:1,objectIDs:[1]});
    return Response.json({objectID:1,isPublicDomain:true,primaryImage:image.url});
  },lib.provider.request);
  const app=createServer(lib,museum);
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const headers={host:'localhost'};
  const list=await app.inject({url:'/api/providers',headers});
  assert.equal(list.json().items[0].settings.enabled,true);
  assert.equal((await app.inject({method:'POST',url:'/api/providers/met/test',headers})).statusCode,200);
  const preview=await app.inject({url:'/api/discover/1/preview',headers});
  assert.equal(preview.statusCode,200,preview.body);assert.deepEqual(preview.rawPayload,png);
  const save=await app.inject({method:'POST',url:'/api/discover/1/save',headers});assert.equal(save.statusCode,200,save.body);
  const before=calls;
  assert.equal((await app.inject({method:'POST',url:'/api/discover/1/save',headers})).statusCode,200);
  assert.equal(calls,before);
  const update=await app.inject({method:'PUT',url:'/api/providers/met',headers,payload:{...lib.provider.settings(),enabled:false}});
  assert.equal(update.statusCode,200,update.body);
  assert.equal((await app.inject({url:'/api/discover?q=landscape',headers})).statusCode,400);
  const local=await app.inject({url:'/api/discover/1/preview',headers});
  assert.equal(local.statusCode,200);assert.deepEqual(local.rawPayload,png);
  assert.equal((await app.inject({url:'/api/discover/999/preview',headers})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:'/api/providers/met/test',headers})).statusCode,400);
  assert.equal((await app.inject({url:'/api/artwork/'+save.json().id+'/original',headers})).statusCode,200);
  assert.equal(calls,before);
  const reopened=new Library(root);try{assert.equal(reopened.provider.settings().enabled,false);assert.equal(reopened.provider.status().usage.daily,before);}finally{reopened.close();}
});

test('persistent cache survives database reopen with distinct search, metadata and preview TTLs',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'provider-cache-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const db=new DatabaseSync(join(root,'requests.sqlite3'));db.exec(PROVIDER_SCHEMA);
  t.after(()=>db.close());
  const path=join(root,'cache.sqlite3');
  let now=1_800_000_000_000;
  const clock={now:()=>now,sleep:async(ms:number)=>{now+=ms;}};
  let cacheDb=new DatabaseSync(path);
  let gateway=new ProviderGateway(db,MET_POLICY,clock,cacheDb);
  let calls=0;
  const send=async()=>{calls++;return Buffer.from('response');};
  const search={url:'https://collectionapi.metmuseum.org/public/collection/v1.1/search?q=lake',kind:'metadata' as const};
  await gateway.request(search,send);await gateway.request(metadata(1),send);await gateway.request(image,send);
  assert.equal(calls,3);
  cacheDb.close();cacheDb=new DatabaseSync(path);
  t.after(()=>cacheDb.close());
  gateway=new ProviderGateway(db,MET_POLICY,clock,cacheDb);
  await gateway.request(search,send);await gateway.request(metadata(1),send);await gateway.request(image,send);
  assert.equal(calls,3);assert.equal(gateway.status().cacheHits,3);
  now+=16*60_000;
  await gateway.request(search,send);await gateway.request(metadata(1),send);await gateway.request(image,send);
  assert.equal(calls,4);
  now+=24*60*60_000;
  await gateway.request(metadata(1),send);await gateway.request(image,send);
  assert.equal(calls,5);
  now+=7*24*60*60_000;await gateway.request(image,send);
  assert.equal(calls,6);
});
test('cache limits evict LRU data; zero and clear preserve request accounting',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  gateway.configureCache({limitMiB:1});
  const send=async()=>Buffer.alloc(600*1024,1);
  await gateway.request(metadata(1),send);
  await gateway.request(metadata(2),send);
  assert.equal(gateway.status().cache.entries,1);
  assert.equal(gateway.status().cache.bytes,600*1024);
  await gateway.request(metadata(2),send);
  assert.equal(gateway.status().usage.daily,2);
  await gateway.request(metadata(1),send);
  assert.equal(gateway.status().usage.daily,3);
  assert.throws(()=>gateway.configureCache({limitMiB:2049}),/Cache limit/);
  gateway.clearCache();assert.equal(gateway.status().cache.entries,0);
  gateway.configureCache({limitMiB:0});await gateway.request(metadata(1),send);await gateway.request(metadata(1),send);
  assert.equal(gateway.status().cache.entries,0);
  assert.equal(gateway.status().usage.daily,5);
});
test('upstream cache directives can prevent or shorten persistent caching',async t=>{
  const {db,gateway,advance}=setup();t.after(()=>db.close());
  let calls=0;
  const met=new MetClient(async url=>{
    calls++;
    const id=Number(String(url).split('/').at(-1));
    return Response.json({objectID:id,isPublicDomain:true,primaryImage:image.url},{headers:{'Cache-Control':id===1?'no-store':'max-age=60','Age':'30'}});
  },gateway.request);
  await met.object(1);await met.object(1);assert.equal(calls,2);
  await met.object(2);await met.object(2);assert.equal(calls,3);
  advance(31_000);await met.object(2);assert.equal(calls,4);
});


test('budget revision upgrades untouched legacy defaults once and preserves customized settings',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(PROVIDER_SCHEMA);
  db.prepare('UPDATE provider_settings SET per_minute=120,per_day=1000,images_per_minute=30 WHERE id=?').run('met');
  db.prepare('INSERT INTO provider_settings(id,enabled,per_minute,per_day,images_per_minute) VALUES(?,?,?,?,?)').run('chicago',0,25,600,20);
  db.prepare('INSERT INTO provider_settings(id,enabled,per_minute,per_day,images_per_minute) VALUES(?,?,?,?,?)').run('cleveland',1,30,600,20);
  const met=new ProviderGateway(db,MET_POLICY);
  const chicago=new ProviderGateway(db,CHICAGO_POLICY);
  const cleveland=new ProviderGateway(db,CLEVELAND_POLICY);
  assert.deepEqual(met.settings(),{enabled:true,...MET_POLICY.ceilings});
  assert.deepEqual(chicago.settings(),{enabled:false,perMinute:25,perDay:600,imagesPerMinute:20});
  assert.deepEqual(cleveland.settings(),{enabled:true,...CLEVELAND_POLICY.ceilings});
  met.update({enabled:true,perMinute:120,perDay:1000,imagesPerMinute:30});
  assert.deepEqual(new ProviderGateway(db,MET_POLICY).settings(),{enabled:true,perMinute:120,perDay:1000,imagesPerMinute:30});
});

test('Met discovery uses one ID search and one metadata lookup per result; previews reuse verified cached records',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  let searches=0,objects=0,images=0;
  const met=new MetClient(async input=>{
    const url=new URL(String(input));
    if(url.host==='images.metmuseum.org'){images++;return new Response('image');}
    if(url.pathname.endsWith('/search')){searches++;return Response.json({total:2,objectIDs:[1,2]});}
    objects++;const id=Number(url.pathname.split('/').at(-1));
    return Response.json({objectID:id,isPublicDomain:true,primaryImage:'https://images.metmuseum.org/'+id+'.jpg',primaryImageSmall:'https://images.metmuseum.org/'+id+'-small.jpg'});
  },gateway.request);
  await met.search('landscape',0,false);
  await Promise.all([met.preview(1),met.preview(2),met.preview(1)]);
  assert.deepEqual([searches,objects,images],[1,2,2]);
  await met.search('landscape',0,false);await met.preview(2);
  assert.deepEqual([searches,objects,images],[1,2,2]);
  await met.download(1);
  assert.deepEqual([searches,objects,images],[1,3,3]);
});
test('abandoned previews never reserve upstream quota, while a shared live subscriber retains its request',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  let finish!:()=>void;
  const gate=new Promise<void>(resolve=>{finish=resolve;});
  const started:number[]=[];
  const send=(id:number)=>async()=>{started.push(id);if(id===1)await gate;return Buffer.from('ok');};
  const first=gateway.request(metadata(1),send(1));
  const abandoned=new AbortController(),shared=new AbortController(),live=new AbortController();
  const obsolete=withPreviewSignal(abandoned.signal,()=>gateway.request(metadata(2),send(2)));
  const rejected=assert.rejects(obsolete,/no longer requested/);
  const sharedWork=withPreviewSignal(shared.signal,()=>gateway.request(metadata(3),send(3)));
  const liveWork=withPreviewSignal(live.signal,()=>gateway.request(metadata(3),send(3)));
  abandoned.abort();shared.abort();finish();
  await Promise.all([first,rejected,sharedWork,liveWork]);
  assert.deepEqual(started,[1,3]);
  assert.equal(gateway.status().usage.daily,2);
  // A disconnected preview cannot initiate its subsequent image request.
  await assert.rejects(withPreviewSignal(abandoned.signal,()=>gateway.request(image,send(4))),/no longer requested/);
  assert.deepEqual(started,[1,3]);
  await gateway.request(metadata(2),send(2));
  assert.deepEqual(started,[1,3,2]);
});

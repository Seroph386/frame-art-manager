import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {ClevelandClient} from '../src/cleveland.ts';
import {CLEVELAND_POLICY,PROVIDER_SCHEMA,ProviderGateway} from '../src/provider-gateway.ts';
import {Library} from '../src/library.ts';
import {createServer} from '../src/server.ts';
import {ProviderRegistry} from '../src/providers.ts';
const web='https://openaccess-cdn.clevelandart.org/2000.1/2000.1_web.jpg';
const print='https://openaccess-cdn.clevelandart.org/2000.1/2000.1_print.jpg';
const images={web:{url:web,filesize:'100000',width:'1000',height:'700'},print:{url:print,filesize:'5000000',width:'3400',height:'2380'},full:{url:'https://openaccess-cdn.clevelandart.org/2000.1/2000.1_full.tif'}};
const item=(id:number,extra:Record<string,unknown>={})=>({id,accession_number:'2000.1',title:'Fixture',creation_date:'1900',share_license_status:'CC0',type:'Painting',creators:[{description:'Test Artist'}],images,...extra});
function setup(){
  const db=new DatabaseSync(':memory:');db.exec(PROVIDER_SCHEMA);
  let now=1800000000000;
  const clock={now:()=>now,sleep:async(ms:number)=>{now+=ms;}};
  const gateway=new ProviderGateway(db,CLEVELAND_POLICY,clock);
  return {db,gateway,clock};
}
test('Cleveland search uses bounded filters, verifies CC0, validates image hosts and selects safe JPEGs',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  let calls=0;
  const client=new ClevelandClient(gateway.request,async(url,init)=>{
    calls++;const u=new URL(String(url));
    assert.equal(u.host,'openaccess-api.clevelandart.org');
    assert.equal(u.searchParams.get('q'),'Claude Monet');
    assert.equal(u.searchParams.get('skip'),'10');
    assert.equal(u.searchParams.get('limit'),'10');
    assert.equal(u.searchParams.get('type'),'Painting');
    assert.equal(u.searchParams.get('has_image'),'1');
    assert.ok(u.searchParams.has('cc0'));
    assert.equal(init?.redirect,'error');
    return Response.json({info:{total:30},data:[item(1),item(2,{share_license_status:'Other'}),item(3,{images:{web:{url:'https://evil.example/a.jpg'}}}),item(4,{images:null}),item(5,{type:'Sculpture'}),item(6,{images:{...images,print:{url:print,filesize:'99999999'}}}),item(1)]});
  });
  await assert.rejects(client.search('Claude Monet',1),/disabled/);assert.equal(calls,0);
  gateway.update({...gateway.settings(),enabled:true});
  const result=await client.search('Claude Monet',1);
  assert.deepEqual(result.items.map(a=>a.objectId),[1,6]);
  assert.deepEqual(result.excluded.map(a=>a.reason),['not_public_domain','unsupported_image_url','missing_primary_image']);
  assert.equal(result.items[0].preview,web);assert.equal(result.items[0].image,print);
  assert.equal(result.items[1].image,web);
  assert.equal(result.items[0].sourceUrl,'https://www.clevelandart.org/art/2000.1');
  assert.equal(result.items[0].artist,'Test Artist');assert.equal(result.nextPage,2);
  await client.search('Claude Monet',1);assert.equal(calls,1);
  await assert.rejects(client.search('Monet',833),/Invalid Cleveland search/);
});
test('Cleveland previews are cached, imports recheck rights and obey bounded transport',async t=>{
  const {db,gateway,clock}=setup();t.after(()=>db.close());
  gateway.update({...gateway.settings(),enabled:true});
  let allowed=true,objects=0;const urls:string[]=[];const times:number[]=[];
  const client=new ClevelandClient(gateway.request,async(url)=>{
    times.push(clock.now());const u=new URL(String(url));
    if(u.host==='openaccess-cdn.clevelandart.org'){urls.push(u.href);return new Response('image');}
    objects++;return Response.json({data:item(1,{share_license_status:allowed?'CC0':'Copyrighted'})});
  });
  await client.preview(1);await client.preview(1);
  assert.equal(objects,1);assert.deepEqual(urls,[web]);
  await client.download(1);assert.equal(objects,2);assert.deepEqual(urls,[web,print]);
  assert.ok(times.every((v,i)=>i===0||v-times[i-1]>=CLEVELAND_POLICY.minIntervalMs));
  allowed=false;await assert.rejects(client.download(1),/No verified/);assert.equal(objects,3);assert.equal(urls.length,2);
  await assert.rejects(gateway.request({url:'https://openaccess-cdn.clevelandart.org.evil.example/a.jpg',kind:'preview'},async()=>Buffer.from('x')),/Untrusted/);
});
test('Cleveland size limit rejects oversized responses before importing',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  gateway.update({...gateway.settings(),enabled:true});
  const client=new ClevelandClient(gateway.request,async url=>String(url)===print?new Response('x',{headers:{'content-length':'22000000'}}):Response.json({data:item(1)}));
  await assert.rejects(client.download(1),/size limit/);
});
test('Cleveland save uses shared library, provenance and deduplication',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'cleveland-provider-'));
  const lib=new Library(root);const gateway=lib.createProviderGateway(CLEVELAND_POLICY);
  const jpeg=await sharp({create:{width:16,height:16,channels:3,background:'green'}}).jpeg().toBuffer();
  let calls=0;
  const registry=new ProviderRegistry();
  registry.register({gateway,client:new ClevelandClient(gateway.request,async url=>{
    calls++;return String(url)===print?new Response(new Uint8Array(jpeg)):Response.json({data:item(1)});
  })});
  const app=createServer(lib,undefined,undefined,registry);
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const headers={host:'localhost'};
  assert.equal((await app.inject({url:'/api/discover?q=art&provider=cleveland',headers})).statusCode,400);assert.equal(calls,0);
  assert.equal((await app.inject({method:'PUT',url:'/api/providers/cleveland',headers,payload:{...gateway.settings(),enabled:true}})).statusCode,200);
  const saved=await app.inject({method:'POST',url:'/api/discover/1/save?provider=cleveland',headers});
  assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().source,'cleveland');
  assert.deepEqual(lib.original(saved.json().id)?.bytes,jpeg);
  assert.equal(lib.providerImports()[0].provider_id,'cleveland');
  const before=calls;
  assert.equal((await app.inject({method:'POST',url:'/api/discover/1/save?provider=cleveland',headers})).statusCode,200);
  assert.equal(calls,before);
  assert.equal((await app.inject({method:'PUT',url:'/api/providers/cleveland',headers,payload:{...gateway.settings(),enabled:false}})).statusCode,200);
  const local=await app.inject({url:'/api/discover/1/preview?provider=cleveland',headers});
  assert.equal(local.statusCode,200);assert.deepEqual(local.rawPayload,jpeg);
  assert.equal((await app.inject({url:'/api/discover/999/preview?provider=cleveland',headers})).statusCode,400);
  assert.equal(calls,before);
});
test('production registry includes Cleveland disabled and configured without credentials',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'cleveland-default-'));
  const app=createServer(new Library(root));
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const result=await app.inject({url:'/api/providers',headers:{host:'localhost'}});
  assert.equal(result.json().items.length,5);
  const c=result.json().items.find((p:{policy:{id:string}})=>p.policy.id==='cleveland');
  assert.ok(c);assert.equal(c.settings.enabled,false);assert.equal(c.configured,true);
});

test('Cleveland cold discovery reuses search records, warm browsing is local, and save rechecks rights',async t=>{
  const {db,gateway,clock}=setup();t.after(()=>db.close());
  gateway.update({...gateway.settings(),enabled:true});
  let allowed=true,cacheable=true,searches=0,objects=0,images=0;
  const client=new ClevelandClient(gateway.request,async input=>{
    const u=new URL(String(input));
    if(u.host==='openaccess-cdn.clevelandart.org'){images++;return new Response('image');}
    if(u.pathname==='/api/artworks'){
      searches++;
      return Response.json({info:{total:2},data:[item(1),item(2,{images:{web:{url:'https://openaccess-cdn.clevelandart.org/2000.2/2000.2_web.jpg'}}})]},{headers:cacheable?{}:{'Cache-Control':'no-store'}});
    }
    objects++;return Response.json({data:item(Number(u.pathname.split('/').at(-1)),{share_license_status:allowed?'CC0':'Copyrighted'})});
  },gateway.cachedMetadata);
  await client.search('landscape',0,false);
  await Promise.all([client.preview(1),client.preview(1),client.preview(2)]);
  assert.deepEqual([searches,objects,images],[1,0,2]);
  await client.search('landscape',0,false);await client.preview(1);
  assert.deepEqual([searches,objects,images],[1,0,2]);
  allowed=false;await assert.rejects(client.download(1),/No verified/);
  assert.deepEqual([searches,objects,images],[1,1,2]);
  allowed=true;
  await clock.sleep(16*60000);
  // Expired search record cannot supply preview rights.
  await client.preview(2);
  assert.equal(objects,2);
  gateway.clearCache();cacheable=false;
  await client.search('no store',0,false);
  await client.preview(1);
  assert.equal(objects,3);
  gateway.update({...gateway.settings(),enabled:false});
  await assert.rejects(client.preview(1),/disabled/);
});

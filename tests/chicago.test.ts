import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {ChicagoClient} from '../src/chicago.ts';
import {CHICAGO_POLICY,PROVIDER_SCHEMA,ProviderGateway} from '../src/provider-gateway.ts';
import {Library} from '../src/library.ts';
import {createServer} from '../src/server.ts';
import {ProviderRegistry} from '../src/providers.ts';

const image='1753b638-d4fb-8e45-3db9-92dde7f053da';
const item=(id:number,extra:Record<string,unknown>={})=>({id,title:'Fixture',artist_display:'Test artist',date_display:'1900',is_public_domain:true,image_id:image,artwork_type_title:'Painting',...extra});
function setup(){
  const db=new DatabaseSync(':memory:');db.exec(PROVIDER_SCHEMA);
  let now=1800000000000;
  const clock={now:()=>now,sleep:async(ms:number)=>{now+=ms;}};
  const gateway=new ProviderGateway(db,CHICAGO_POLICY,clock);
  return {db,gateway,clock};
}
test('Chicago is opt-in, requires safe contact and never exposes contact in status',async t=>{
  const {db,gateway,clock}=setup();t.after(()=>db.close());
  assert.equal(gateway.settings().enabled,false);
  assert.throws(()=>gateway.update({...gateway.settings(),enabled:true}),/contact/);
  assert.throws(()=>gateway.configureContact({email:'invalid\r\nheader@example.org'}),/valid contact/);
  gateway.configureContact({email:'fixture@example.org'});
  assert.equal(gateway.status().configured,true);
  assert.ok(!JSON.stringify(gateway.status()).includes('fixture@example.org'));
  gateway.update({...gateway.settings(),enabled:true});
  assert.throws(()=>gateway.configureContact({email:''}),/Disable/);
  const reopened=new ProviderGateway(db,CHICAGO_POLICY,clock);
  assert.equal(reopened.settings().enabled,true);
  assert.equal(reopened.contact(),'fixture@example.org');
  reopened.update({...reopened.settings(),enabled:false});
  reopened.configureContact({email:''});
  assert.equal(reopened.status().configured,false);
});
test('Chicago search uses bounded pagination and verifies public domain and image IDs',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  gateway.configureContact({email:'fixture@example.org'});gateway.update({...gateway.settings(),enabled:true});
  let calls=0;
  const client=new ChicagoClient(()=>gateway.contact(),gateway.request,async(url,init)=>{
    calls++;
    const u=new URL(String(url));
    assert.equal(u.host,'api.artic.edu');
    assert.equal(u.searchParams.get('query[bool][must][0][multi_match][query]'),'Claude Monet');
    assert.equal(u.searchParams.get('query[bool][filter][0][term][is_public_domain]'),'true');
    assert.equal(u.searchParams.get('query[bool][filter][2][match_phrase][artwork_type_title]'),'Painting');
    assert.equal(u.searchParams.get('limit'),'10');assert.equal(u.searchParams.get('page'),'2');
    assert.equal(new Headers(init?.headers).get('AIC-User-Agent'),'FrameArtManager (fixture@example.org)');
    assert.equal(init?.redirect,'error');
    return Response.json({pagination:{total:2000},data:[item(1),item(2,{is_public_domain:false}),item(3,{image_id:'../../evil'}),item(4,{image_id:null}),item(5,{artwork_type_title:'Sculpture'})]});
  });
  const result=await client.search('Claude Monet',1);
  assert.deepEqual(result.items.map(a=>a.objectId),[1]);
  assert.deepEqual(result.excluded.map(a=>a.reason),['not_public_domain','unsupported_image_url','missing_primary_image']);
  assert.equal(result.items[0].preview,'https://www.artic.edu/iiif/2/'+image+'/full/843,/0/default.jpg');
  assert.equal(result.nextPage,2);
  await client.search('Claude Monet',1);assert.equal(calls,1);
  await assert.rejects(client.search('Monet',100),/1,000/);assert.equal(calls,1);
});
test('Chicago downloads use fresh metadata, permitted size, shared pacing and stop on revoked rights',async t=>{
  const {db,gateway,clock}=setup();t.after(()=>db.close());
  gateway.configureContact({email:'fixture@example.org'});gateway.update({...gateway.settings(),enabled:true});
  let allowed=true,objects=0;const images:string[]=[];const times:number[]=[];
  const client=new ChicagoClient(()=>gateway.contact(),gateway.request,async(url,init)=>{
    times.push(clock.now());const u=new URL(String(url));
    if(u.host==='www.artic.edu'){
      images.push(u.pathname);
      assert.equal(new Headers(init?.headers).get('AIC-User-Agent'),null);
      return new Response('image');
    }
    objects++;return Response.json({data:item(1,{is_public_domain:allowed})});
  });
  await client.preview(1);await client.preview(1);
  assert.equal(objects,1);assert.equal(images.length,1);
  await client.download(1);
  assert.equal(objects,2);assert.equal(images.length,2);
  assert.ok(images[1].endsWith('/full/1686,/0/default.jpg'));
  assert.ok(times.every((v,i)=>i===0||v-times[i-1]>=CHICAGO_POLICY.minIntervalMs));
  allowed=false;await assert.rejects(client.download(1),/No verified/);
  assert.equal(objects,3);assert.equal(images.length,2);
  await assert.rejects(gateway.request({url:'https://www.artic.edu.evil.example/iiif/2/x',kind:'preview'},async()=>Buffer.from('x')),/Untrusted/);
});
test('Chicago default registration and contact setup; mock end-to-end save preserves bytes',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'chicago-provider-'));
  const lib=new Library(root);
  const gateway=lib.createProviderGateway(CHICAGO_POLICY);
  const png=await sharp({create:{width:16,height:16,channels:3,background:'green'}}).png().toBuffer();
  let calls=0;
  const registry=new ProviderRegistry();
  const client=new ChicagoClient(()=>gateway.contact(),gateway.request,async url=>{
    calls++;const u=new URL(String(url));
    if(u.host==='www.artic.edu')return new Response(new Uint8Array(png));
    if(u.pathname.endsWith('/search'))return Response.json({pagination:{total:1},data:[item(1)]});
    return Response.json({data:item(1)});
  });
  registry.register({gateway,client});
  const app=createServer(lib,undefined,undefined,registry);
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const headers={host:'localhost'};
  assert.equal((await app.inject({url:'/api/discover?q=art&provider=chicago',headers})).statusCode,400);
  assert.equal(calls,0);
  const contact=await app.inject({method:'PUT',url:'/api/providers/chicago/contact',headers,payload:{email:'fixture@example.org'}});
  assert.equal(contact.statusCode,200,contact.body);assert.ok(!contact.body.includes('fixture@example.org'));
  assert.equal((await app.inject({method:'PUT',url:'/api/providers/chicago',headers,payload:{...gateway.settings(),enabled:true}})).statusCode,200);
  const saved=await app.inject({method:'POST',url:'/api/discover/1/save?provider=chicago',headers});
  assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().source,'chicago');
  assert.deepEqual(lib.original(saved.json().id)?.bytes,png);
  assert.equal(lib.providerImports()[0].provider_id,'chicago');
  const before=calls;
  assert.equal((await app.inject({method:'POST',url:'/api/discover/1/save?provider=chicago',headers})).statusCode,200);
  assert.equal(calls,before);
  assert.equal((await app.inject({method:'PUT',url:'/api/providers/chicago',headers,payload:{...gateway.settings(),enabled:false}})).statusCode,200);
  const local=await app.inject({url:'/api/discover/1/preview?provider=chicago',headers});
  assert.equal(local.statusCode,200);assert.deepEqual(local.rawPayload,png);
  assert.equal((await app.inject({url:'/api/discover/999/preview?provider=chicago',headers})).statusCode,400);
  assert.equal(calls,before);
});
test('production registry includes Chicago disabled by default',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'chicago-default-'));
  const app=createServer(new Library(root));
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const result=await app.inject({url:'/api/providers',headers:{host:'localhost'}});
  const chicago=result.json().items.find((p:{policy:{id:string}})=>p.policy.id==='chicago');
  assert.ok(chicago);assert.equal(chicago.settings.enabled,false);assert.equal(chicago.configured,false);
});

test('Chicago cold discovery reuses search records, warm browsing is local, and save rechecks rights',async t=>{
  const {db,gateway,clock}=setup();t.after(()=>db.close());
  gateway.configureContact({email:'fixture@example.org'});gateway.update({...gateway.settings(),enabled:true});
  let allowed=true,cacheable=true,searches=0,objects=0,images=0;
  const client=new ChicagoClient(()=>gateway.contact(),gateway.request,async input=>{
    const u=new URL(String(input));
    if(u.host==='www.artic.edu'){images++;return new Response('image');}
    if(u.pathname.endsWith('/search')){
      searches++;
      return Response.json({pagination:{total:2},data:[item(1),item(2,{image_id:'2753b638-d4fb-8e45-3db9-92dde7f053da'})]},{headers:cacheable?{}:{'Cache-Control':'no-store'}});
    }
    objects++;return Response.json({data:item(Number(u.pathname.split('/').at(-1)),{is_public_domain:allowed})});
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

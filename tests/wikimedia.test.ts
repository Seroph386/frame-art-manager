import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {WikimediaClient} from '../src/wikimedia.ts';
import {WIKIMEDIA_POLICY,PROVIDER_SCHEMA,ProviderGateway} from '../src/provider-gateway.ts';
import {ProviderRegistry} from '../src/providers.ts';
import {Library} from '../src/library.ts';
import {createServer} from '../src/server.ts';
import {createManagedBackup,managedBundle} from '../src/backup.ts';
import {previewMerge,mergeBackup} from '../src/backup-merge.ts';

const meta=(v:unknown)=>({value:v});
const file=(id:number,extra:Record<string,unknown>={},rights:Record<string,unknown>={})=>({
  pageid:id,ns:6,title:'File:Fixture '+id+'.jpg',index:id,
  imageinfo:[{mime:'image/jpeg',size:100000,width:1800,height:1000,
    url:'https://upload.wikimedia.org/wikipedia/commons/a/ab/Fixture_'+id+'.jpg',
    thumburl:'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Fixture_'+id+'.jpg/800px-Fixture_'+id+'.jpg',
    extmetadata:{LicenseShortName:meta('Public domain'),Copyrighted:meta('False'),AttributionRequired:meta('false'),Restrictions:meta(''),Artist:meta('<a href="/wiki/Artist">Fixture Artist</a>'),ObjectName:meta('Fixture &amp; art'),DateTimeOriginal:meta('1900'),...rights},...extra}]
});
function setup(){
  const db=new DatabaseSync(':memory:');db.exec(PROVIDER_SCHEMA);let now=1800000000000;
  const clock={now:()=>now,sleep:async(ms:number)=>{now+=ms;}};
  const gateway=new ProviderGateway(db,WIKIMEDIA_POLICY,clock);
  gateway.update({...gateway.settings(),enabled:true});return {db,gateway,clock};
}
test('Commons batches search metadata, preserves licenses, rejects restricted and unsafe files, and reuses cached previews',async t=>{
  const {db,gateway,clock}=setup();t.after(()=>db.close());
  let searches=0,objects=0,images=0,allowed=true;
  const client=new WikimediaClient(gateway.request,async(input,init)=>{
    const u=new URL(String(input));assert.match(new Headers(init?.headers).get('User-Agent')??'',/FrameArtManager.*https:\/\/github.com/);
    assert.equal(init?.redirect,'error');
    if(u.host==='upload.wikimedia.org'){images++;return new Response('fixture image');}
    assert.equal(u.searchParams.get('maxlag'),'5');
    assert.match(u.searchParams.get('iiprop')??'',/extmetadata/);
    if(u.searchParams.has('generator')){
      searches++;assert.equal(u.searchParams.get('gsrnamespace'),'6');
      assert.equal(u.searchParams.get('gsrlimit'),'10');
      return Response.json({batchcomplete:true,continue:{gsroffset:10,continue:'gsroffset||'},query:{pages:[
        file(2,{}, {LicenseShortName:meta('CC0')}),
        file(1),
        file(3,{}, {Copyrighted:meta('True'),LicenseShortName:meta('CC BY-SA 4.0')}),
        file(4,{}, {Restrictions:meta(['trademark'])}),
        file(5,{url:'https://example.org/file.jpg'}),
        file(6,{size:21000001}),
        file(7,{}, {DeletionReason:meta('Under review')}),
        file(8,{mime:'image/svg+xml'}),
        file(9,{}, {AttributionRequired:meta('true')})
      ]}});
    }
    objects++;const id=Number(u.searchParams.get('pageids'));
    return Response.json({batchcomplete:true,query:{pages:[file(id,{},allowed?{}:{Copyrighted:meta('True')})]}});
  },gateway.cachedMetadata);
  const first=await client.search('landscape',0,false);
  assert.deepEqual(first.items.map(x=>[x.objectId,x.license]),[[1,'Public domain'],[2,'CC0']]);
  assert.equal(first.items[0].artist,'Fixture Artist');assert.equal(first.items[0].title,'Fixture & art');
  assert.equal(first.nextPage,1);assert.equal(first.excluded.length,7);
  await Promise.all([client.preview(1),client.preview(2),client.preview(1)]);
  assert.deepEqual([searches,objects,images],[1,0,2]);
  await client.search('landscape',0,false);await client.preview(1);
  assert.deepEqual([searches,objects,images],[1,0,2]);
  allowed=false;await assert.rejects(client.download(1),/No verified/);
  assert.deepEqual([searches,objects,images],[1,1,2]);
  allowed=true;await clock.sleep(16*60000);
  await client.preview(2);assert.equal(objects,2);
  gateway.update({...gateway.settings(),enabled:false});await assert.rejects(client.preview(1),/disabled/);
});
test('Commons respects maxlag and HTTP 503 cooldown without retries or caching error payloads',async t=>{
  const {db,gateway,clock}=setup();t.after(()=>db.close());
  let calls=0;
  const client=new WikimediaClient(gateway.request,async()=>{
    calls++;
    return calls===1?Response.json({error:{code:'maxlag'}},{headers:{'Retry-After':'120'}}):new Response(null,{status:503,headers:{'Retry-After':'180'}});
  },gateway.cachedMetadata);
  await assert.rejects(client.search('landscape'),/pause/);
  assert.equal(gateway.status().cooldownUntil,clock.now()+120000);
  await assert.rejects(client.search('landscape'),/cooling down/);assert.equal(calls,1);
  await clock.sleep(120000);
  await assert.rejects(client.search('landscape'),/503/);assert.equal(calls,2);
  assert.equal(gateway.status().cooldownUntil,clock.now()+180000);
  assert.equal(gateway.status().cacheEntries,0);
});
test('Commons public domain import preserves provenance through portable backup and restore',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'fam-commons-'));
  const lib=new Library(join(root,'source')),target=new Library(join(root,'target'));
  const registry=new ProviderRegistry(),gateway=lib.createProviderGateway(WIKIMEDIA_POLICY);
  gateway.update({...gateway.settings(),enabled:true});
  const jpeg=await sharp({create:{width:64,height:64,channels:3,background:'blue'}}).jpeg().toBuffer();
  const client=new WikimediaClient(async(_spec,send)=>send(),async(input)=>String(input).includes('upload.wikimedia.org')?new Response(new Uint8Array(jpeg)):Response.json({batchcomplete:true,query:{pages:[file(12)]}}));
  registry.register({gateway,client});
  const app=createServer(lib,undefined,undefined,registry);
  t.after(async()=>{await app.close();target.close();rmSync(root,{recursive:true,force:true});});
  const saved=await app.inject({method:'POST',url:'/api/discover/12/save?provider=wikimedia',headers:{host:'localhost'}});
  assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().license,'Public domain');
  assert.equal(lib.providerImports()[0].license,'Public domain');
  const backup=createManagedBackup(lib.root),bundle=managedBundle(lib.root,backup.id);
  const plan=previewMerge(target.root,bundle);
  mergeBackup(target.root,bundle,{planId:plan.planId,choices:Object.fromEntries(plan.conflicts.map(c=>[c.id,'backup'])),restoreTokens:false});
  assert.equal(target.savedProvider('wikimedia',12)?.license,'Public domain');
  assert.equal(target.providerImports()[0].source_url,'https://commons.wikimedia.org/wiki/Special:Redirect/page/12');
});
test('production Commons provider is opt-in and needs no account',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'fam-commons-default-'));
  const app=createServer(new Library(root));t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const list=await app.inject({url:'/api/providers',headers:{host:'localhost'}});
  const commons=list.json().items.find((v:{policy:{id:string}})=>v.policy.id==='wikimedia');
  assert.ok(commons);assert.equal(commons.settings.enabled,false);assert.equal(commons.configured,true);
});


test('Commons accepts official migrated thumbnail URLs and public-domain mark labels without broadening original hosts',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  const thumbnail='https://thumb.wikimedia.org/wikipedia/commons/thumb/b/ba/Water_Lilies_(Monet,_1919).JPG/960px-Water_Lilies_(Monet,_1919).JPG';
  const original='https://upload.wikimedia.org/wikipedia/commons/b/ba/Water_Lilies_(Monet,_1919).JPG';
  const rows=[
    file(1,{url:original,thumburl:thumbnail},{LicenseShortName:meta('PDM')}),
    file(2,{thumburl:thumbnail.replace('thumb.wikimedia.org','thumb.wikimedia.org.example.org')}),
    file(3,{url:thumbnail}),
    file(4,{thumburl:thumbnail},{LicenseShortName:meta('Creative Commons Public Domain Mark 1.0'),Copyrighted:meta('True')}),
    file(5,{thumburl:thumbnail},{LicenseShortName:meta('PDM'),AttributionRequired:meta('True')})
  ];
  let calls=0;
  const client=new WikimediaClient(gateway.request,async input=>{
    const u=new URL(String(input));calls++;
    if(u.host==='thumb.wikimedia.org')return new Response('fixture image');
    assert.equal(u.searchParams.get('iiurlwidth'),'960');
    assert.equal(u.searchParams.get('gsrsearch'),'Monet water lilies');
    return Response.json({batchcomplete:true,query:{pages:rows}});
  },gateway.cachedMetadata);
  const result=await client.search('Monet water lilies',0,false);
  assert.deepEqual(result.items.map(v=>[v.objectId,v.license]),[[1,'Public domain']]);
  assert.equal(result.excluded.length,4);
  await client.preview(1);assert.equal(calls,2);
  await client.preview(1);assert.equal(calls,2);
  await assert.rejects(gateway.request({url:thumbnail,kind:'download'},async()=>Buffer.from('unexpected')),/Untrusted/);
  await assert.rejects(gateway.request({url:thumbnail.replace('/commons/thumb/','/commons/'),kind:'preview'},async()=>Buffer.from('unexpected')),/Untrusted/);
  await assert.rejects(gateway.request({url:thumbnail.replace('thumb.wikimedia.org','thumb.wikimedia.org.example.org'),kind:'preview'},async()=>Buffer.from('unexpected')),/Untrusted/);
});
test('Commons connection check uses one known file lookup and reports exclusion distinctly',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  const title='File:Monet Water Lilies 1916.jpg';let mode='eligible',calls=0;
  const client=new WikimediaClient(gateway.request,async input=>{
    calls++;const u=new URL(String(input));
    assert.equal(u.searchParams.get('titles'),title);
    assert.equal(u.searchParams.has('generator'),false);
    const row={...file(12,{width:601,height:600,size:71000},{LicenseShortName:meta(mode==='restricted'?'CC BY-SA 4.0':'PDM')}),title};
    return Response.json({batchcomplete:true,query:{pages:mode==='missing'?[]:[row]}});
  },gateway.cachedMetadata);
  await client.testConnection();assert.equal(calls,1);
  mode='restricted';await assert.rejects(client.testConnection(),/reference file was excluded: not_public_domain/);assert.equal(calls,2);
  mode='missing';await assert.rejects(client.testConnection(),/reference file was missing or unexpected/);assert.equal(calls,3);
});

test('Commons accepts imageinfo provenance on originals and thumbnails but rejects unknown or duplicate query parameters',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  const tracking='?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=';
  const original='https://upload.wikimedia.org/wikipedia/commons/a/ab/Fixture_1.jpg'+tracking+'original';
  const thumb='https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Fixture_1.jpg/960px-Fixture_1.jpg'+tracking+'thumbnail';
  const rows=[file(1,{url:original,thumburl:thumb}),file(2,{url:original+'&redirect=https://evil.example'}),file(3,{thumburl:thumb+'&utm_source=commons.wikimedia.org'}),file(4,{url:original.replace('commons.wikimedia.org','evil.example')})];
  const calls:string[]=[];
  const client=new WikimediaClient(gateway.request,async input=>{
    const u=new URL(String(input));calls.push(u.href);
    if(u.host!=='commons.wikimedia.org'){
      assert.equal(u.searchParams.get('utm_source'),'commons.wikimedia.org');
      assert.equal(u.searchParams.get('utm_campaign'),'imageinfo');
      return new Response('image');
    }
    if(u.searchParams.has('generator'))return Response.json({batchcomplete:true,query:{pages:rows}});
    return Response.json({batchcomplete:true,query:{pages:[rows[0]]}});
  },gateway.cachedMetadata);
  const result=await client.search('Monet',0,false);
  assert.deepEqual(result.items.map(v=>v.objectId),[1]);assert.equal(result.excluded.length,3);
  await client.preview(1);await client.preview(1);assert.equal(calls.length,2);
  await client.download(1);assert.equal(calls.length,4);
  assert.equal(new URL(calls[3]).searchParams.get('utm_content'),'original');
});
test('Commons reference diagnostics distinguish original URL, preview URL and size validation',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  let extra:Record<string,unknown>={url:'https://evil.example/a.jpg'};
  const client=new WikimediaClient(gateway.request,async()=>Response.json({batchcomplete:true,query:{pages:[{...file(1,extra),title:'File:Monet Water Lilies 1916.jpg'}]}}),gateway.cachedMetadata);
  await assert.rejects(client.testConnection(),/original URL failed validation/);
  extra={thumburl:'https://evil.example/a.jpg'};
  await assert.rejects(client.testConnection(),/thumbnail URL failed validation/);
  extra={size:21000001};
  await assert.rejects(client.testConnection(),/original exceeds byte\/pixel limit/);
});


test('Commons small originals may be returned as thumbnail_unscaled with the same verified file path',async t=>{
  const {db,gateway}=setup();t.after(()=>db.close());
  const title='File:Monet Water Lilies 1916.jpg';
  const base='https://upload.wikimedia.org/wikipedia/commons/a/ab/Monet_Water_Lilies_1916.jpg';
  const tags='?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=';
  const original=base+tags+'original',thumb=base+tags+'thumbnail_unscaled';
  const eligible={...file(1,{url:original,thumburl:thumb,width:601,height:600,size:71000}),title};
  const rows=[eligible,file(2,{url:original,thumburl:thumb.replace('1916.jpg','1917.jpg')}),file(3,{url:thumb,thumburl:thumb}),file(4,{url:original,thumburl:thumb.replace('upload.wikimedia.org','evil.example')})];
  let metadata=0,images=0;
  const client=new WikimediaClient(gateway.request,async input=>{
    const url=new URL(String(input));
    if(url.host==='upload.wikimedia.org'){
      images++;assert.equal(url.searchParams.get('utm_content'),'thumbnail_unscaled');
      return new Response('fixture image');
    }
    metadata++;
    return Response.json({batchcomplete:true,query:{pages:url.searchParams.has('titles')?[eligible]:rows}});
  },gateway.cachedMetadata);
  await client.testConnection();assert.equal(metadata,1);
  const result=await client.search('Monet',0,false);
  assert.deepEqual(result.items.map(a=>a.objectId),[1]);assert.equal(result.excluded.length,3);
  await client.preview(1);await client.preview(1);
  assert.deepEqual([metadata,images],[2,1]);
});

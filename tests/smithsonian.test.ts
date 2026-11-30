import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,writeFileSync,symlinkSync,readFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {SmithsonianClient} from '../src/smithsonian.ts';
import {ProviderCredentials,smithsonianCredential} from '../src/provider-credentials.ts';
import {DatabaseSync} from 'node:sqlite';
import {ProviderGateway,PROVIDER_SCHEMA,SMITHSONIAN_POLICY} from '../src/provider-gateway.ts';
import {Library} from '../src/library.ts';
import {createServer} from '../src/server.ts';
import {ProviderRegistry} from '../src/providers.ts';
import {createManagedBackup,managedBundle} from '../src/backup.ts';
import {previewMerge,mergeBackup} from '../src/backup-merge.ts';

const key='synthetic-key-for-tests-only';
const id='edanmdm:saam_1980.10';
const image='https://ids.si.edu/ids/deliveryService/id/ark:/65665/m3fixture';
const row=(url=id,access='CC0',content=image)=>({
  url,type:'edanmdm',title:'Modern fixture',content:{
    descriptiveNonRepeating:{title:{content:'Modern fixture'},metadata_usage:{access:'CC0'},online_media:{media:[{type:'Images',usage:{access},content}]}},
    indexedStructured:{object_type:['Paintings']},freetext:{name:[{label:'Artist',content:'Fixture artist'}],date:[{label:'Date',content:'1930'}]}
  }
});
const response=(value:unknown)=>new Response(JSON.stringify({status:200,response:value}),{headers:{'Content-Type':'application/json'}});
test('Smithsonian search and fresh object verification accept only CC0 media on IDS; key is header-only',async()=>{
  let restricted=false;
  const calls:{url:string;key:string|null}[]=[];
  const client=new SmithsonianClient(()=>key,async(spec,send)=>{assert.ok(!spec.url.includes(key));return send();},async(input,init)=>{
    const url=String(input);calls.push({url,key:new Headers(init?.headers).get('X-Api-Key')});
    assert.equal(init?.redirect,'error');
    if(url.includes('/search?'))return response({rowCount:4,rows:[row(),row('edanmdm:saam_2','Usage conditions apply'),row('edanmdm:saam_3','CC0','https://example.com/image'),row()]});
    if(url.includes('/content/'))return response(row(id,restricted?'Usage conditions apply':'CC0'));
    return new Response(new Uint8Array([1,2,3]));
  });
  const result=await client.searchAvailable('abstract',0,false);
  assert.deepEqual(result.result.items.map(a=>a.objectId),[id]);
  assert.equal(result.result.excluded.length,2);
  assert.equal(result.result.items[0].artist,'Fixture artist');
  assert.equal((await client.download(id)).bytes.length,3);
  assert.equal(calls[0].key,key);
  assert.equal(calls[1].key,key);
  assert.equal(calls[2].key,null);
  assert.ok(calls[0].url.includes('/category/art_design/search'));
  restricted=true;
  await assert.rejects(client.download(id),/CC0/);
  assert.equal(calls.length,4);
  await assert.rejects(client.preview('edanmdm:../bad'),/Invalid/);
});
test('Smithsonian setup remains disabled without secret and never exposes the key',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'fam-smithsonian-key-'));
  const file=join(root,'secret');writeFileSync(file,key+'\n',{mode:0o600});
  const link=join(root,'link');symlinkSync(file,link);
  assert.equal(smithsonianCredential({})(),null);
  assert.throws(()=>smithsonianCredential({FRAME_ART_SMITHSONIAN_KEY_FILE:link}),/Invalid or unreadable/);
  const credential=smithsonianCredential({FRAME_ART_SMITHSONIAN_KEY_FILE:file});
  assert.equal(credential(),key);
  const lib=new Library(join(root,'library')),app=createServer(lib,undefined,undefined,undefined,undefined,credential);
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const headers={host:'localhost'};
  const list=await app.inject({url:'/api/providers',headers});
  const status=list.json().items.find((p:any)=>p.policy.id==='smithsonian');
  assert.equal(status.configured,true);assert.equal(status.settings.enabled,false);assert.ok(!list.body.includes(key));
  const missing=lib.createProviderGateway(SMITHSONIAN_POLICY);
  assert.equal(missing.status().configured,false);
  assert.throws(()=>missing.update({...missing.settings(),enabled:true}),/key/);
});
test('Smithsonian string ID saves through existing API and round trips through backup without credential',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'fam-smithsonian-import-'));
  const lib=new Library(join(root,'source')),target=new Library(join(root,'target'));
  const registry=new ProviderRegistry(),gateway=lib.createProviderGateway(SMITHSONIAN_POLICY,()=>key);
  const png=await sharp({create:{width:64,height:64,channels:3,background:'purple'}}).png().toBuffer();
  const client=new SmithsonianClient(()=>key,async(_spec,send)=>send(),async(input)=>String(input).includes('/content/')?response(row()):new Response(new Uint8Array(png)));
  registry.register({gateway,client});
  const app=createServer(lib,undefined,undefined,registry);
  t.after(async()=>{await app.close();target.close();rmSync(root,{recursive:true,force:true});});
  gateway.update({...gateway.settings(),enabled:true});
  const headers={host:'localhost'};
  const saved=await app.inject({method:'POST',url:'/api/discover/'+encodeURIComponent(id)+'/save?provider=smithsonian',headers});
  assert.equal(saved.statusCode,200,saved.body);
  assert.equal(lib.providerImports()[0].object_id,id);
  assert.equal(lib.savedProvider('smithsonian',id)?.id,saved.json().id);
  const backup=createManagedBackup(lib.root),bundle=managedBundle(lib.root,backup.id);
  const plan=previewMerge(target.root,bundle);
  mergeBackup(target.root,bundle,{planId:plan.planId,choices:Object.fromEntries(plan.conflicts.map(c=>[c.id,'backup'])),restoreTokens:false});
  assert.equal(target.savedProvider('smithsonian',id)?.id,saved.json().id);
  assert.equal(target.createProviderGateway(SMITHSONIAN_POLICY).status().configured,false);
});


test('UI key storage is write-only, survives restart, excludes secrets from backup and supports rotation',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'fam-ui-key-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const folder=join(root,'library'),headers={host:'localhost',origin:'http://localhost'};
  const endpoint='/api/providers/smithsonian/credential';
  const findStatus=(response:any)=>response.json().items.find((p:any)=>p.policy.id==='smithsonian');
  let lib=new Library(folder),app=createServer(lib);
  try{
    const before=await app.inject({url:'/api/providers',headers});
    assert.equal(findStatus(before).credentialSource,'none');
    const bad=await app.inject({method:'PUT',url:endpoint,headers,payload:{key:'bad'}});
    assert.equal(bad.statusCode,400);
    const saved=await app.inject({method:'PUT',url:endpoint,headers,payload:{key}});
    assert.equal(saved.statusCode,200,saved.body);
    assert.equal(saved.json().configured,true);assert.equal(saved.json().credentialSource,'stored');assert.ok(!saved.body.includes(key));
    assert.equal((await app.inject({url:endpoint,headers})).statusCode,404);
    const ciphertext=readFileSync(join(folder,'credentials','smithsonian.enc'));
    assert.ok(!ciphertext.includes(Buffer.from(key)));
    assert.equal(statSync(join(folder,'credentials','master.key')).mode&0o777,0o600);
    assert.equal(statSync(join(folder,'credentials','smithsonian.enc')).mode&0o777,0o600);
    assert.equal(new ProviderCredentials(folder).get(),key);
    const backup=createManagedBackup(folder),bundle=managedBundle(folder,backup.id);
    const manifest=readFileSync(join(bundle,'manifest.json'),'utf8');
    assert.ok(!manifest.includes('credentials')&&!manifest.includes(key));
    assert.ok(!readFileSync(join(bundle,'catalog.sqlite3')).includes(Buffer.from(key)));
    const status=saved.json();
    assert.equal((await app.inject({method:'PUT',url:'/api/providers/smithsonian',headers,payload:{...status.settings,enabled:true}})).statusCode,200);
    assert.equal((await app.inject({method:'PUT',url:endpoint,headers,payload:{key:''}})).statusCode,409);
  }finally{await app.close();}
  lib=new Library(folder);app=createServer(lib);
  try{
    const after=findStatus(await app.inject({url:'/api/providers',headers}));
    assert.equal(after.configured,true);assert.equal(after.settings.enabled,true);
    assert.equal((await app.inject({method:'PUT',url:'/api/providers/smithsonian',headers,payload:{...after.settings,enabled:false}})).statusCode,200);
    const replacement='replacement-key-for-tests-only';
    const rotated=await app.inject({method:'PUT',url:endpoint,headers,payload:{key:replacement}});
    assert.equal(rotated.statusCode,200,rotated.body);assert.ok(!rotated.body.includes(replacement));
    assert.equal(new ProviderCredentials(folder).get(),replacement);
    const removed=await app.inject({method:'PUT',url:endpoint,headers,payload:{key:''}});
    assert.equal(removed.statusCode,200,removed.body);assert.equal(removed.json().configured,false);
    assert.equal(new ProviderCredentials(folder).get(),null);
  }finally{await app.close();}
});
test('key configuration rejects unauthenticated remote settings and respects externally mounted credentials',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'fam-key-access-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const endpoint='/api/providers/smithsonian/credential';
  const origin='https://art.example.org',headers={host:'art.example.org',origin};
  let lib=new Library(join(root,'untrusted')),app=createServer(lib,undefined,undefined,undefined,{origins:[origin]});
  try{assert.equal((await app.inject({method:'PUT',url:endpoint,headers,payload:{key}})).statusCode,403);}
  finally{await app.close();}
  const auth='Basic '+Buffer.from('admin:synthetic-admin-password').toString('base64');
  lib=new Library(join(root,'trusted'));
  app=createServer(lib,undefined,undefined,undefined,{origins:[origin],credential:{username:'admin',digest:createHash('sha256').update('admin:synthetic-admin-password').digest()}});
  try{
    assert.equal((await app.inject({method:'PUT',url:endpoint,headers,payload:{key}})).statusCode,401);
    assert.equal((await app.inject({method:'PUT',url:endpoint,headers:{...headers,authorization:auth},payload:{key}})).statusCode,200);
  }finally{await app.close();}
  lib=new Library(join(root,'external'));app=createServer(lib,undefined,undefined,undefined,undefined,()=>key);
  try{
    const saved=await app.inject({method:'PUT',url:endpoint,headers:{host:'localhost'},payload:{key:'replacement-key-for-tests-only'}});
    assert.equal(saved.statusCode,400);assert.match(saved.body,/external secret/);assert.ok(!saved.body.includes(key));
  }finally{await app.close();}
});


test('Smithsonian handles real SAAM-style legacy IDS records and does not forward arbitrary image parameters',async()=>{
  const legacy='edanmdm:saam_1971.447.4';
  const ark='edanmdm:saam_2';
  const oldHttp='edanmdm:saam_3';
  const rows=[
    row(legacy,'CC0','https://ids.si.edu/ids/deliveryService?id=SAAM-1971.447.4_1'),
    row(ark,'CC0','https://ids.si.edu/ids/deliveryService/id/ark:/65665/m3fixture'),
    row(oldHttp,'CC0','http://ids.si.edu/ids/deliveryService?id=SAAM-fixture&max=90&format=tiff'),
    row('edanmdm:saam_4','CC0','https://ids.si.edu/ids/deliveryService?id=https://example.org/a.jpg'),
    row('edanmdm:saam_5','CC0','https://ids.si.edu/ids/deliveryService?id=SAFE&id=OTHER'),
    row('edanmdm:saam_6','Usage conditions apply','https://ids.si.edu/ids/deliveryService?id=SAAM-restricted'),
    row('edanmdm:saam_7','CC0','https://ids.si.edu.example.org/ids/deliveryService?id=SAFE')
  ];
  const client=new SmithsonianClient(()=>key,async(_spec,send)=>send(),async(input)=>{
    const url=new URL(String(input));
    assert.equal(url.searchParams.get('q'),'Studio Interior');
    assert.equal(url.searchParams.get('rows'),'10');
    return response({rowCount:rows.length,rows});
  });
  const result=await client.search('Studio Interior',0,true);
  assert.deepEqual(result.items.map(a=>a.objectId),[legacy,ark,oldHttp]);
  assert.equal(result.excluded.length,4);
  for(const item of result.items){
    const full=new URL(item.image),preview=new URL(item.preview);
    assert.equal(full.protocol,'https:');
    assert.equal(full.host,'ids.si.edu');
    assert.equal(full.pathname,'/ids/deliveryService');
    assert.deepEqual([...full.searchParams.keys()],['id','max']);
    assert.equal(full.searchParams.get('max'),'4096');
    assert.equal(preview.searchParams.get('max'),'800');
  }
  assert.equal(new URL(result.items[0].image).searchParams.get('id'),'SAAM-1971.447.4_1');
  assert.equal(new URL(result.items[1].image).searchParams.get('id'),'ark:/65665/m3fixture');
  await client.testConnection();
});
test('Smithsonian connection check rejects a successful but empty or entirely excluded search',async()=>{
  for(const rows of [[],[row(id,'Usage conditions apply')]]){
    const client=new SmithsonianClient(()=>key,async(spec,send)=>{assert.equal(spec.fresh,true);return send();},async()=>response({rowCount:rows.length,rows}));
    await assert.rejects(client.testConnection(),/known-artwork test found no supported CC0 images/);
  }
});


test('Smithsonian previews reuse cached search metadata and retain fresh verification on save',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(PROVIDER_SCHEMA);
  let now=1000000;
  const gateway=new ProviderGateway(db,SMITHSONIAN_POLICY,{now:()=>now,sleep:async ms=>{now+=ms;}},db,()=>key);
  gateway.update({...gateway.settings(),enabled:true});
  const ids=Array.from({length:10},(_,i)=>'edanmdm:saam_'+(i+1));
  const calls:{url:string;at:number}[]=[];
  const client=new SmithsonianClient(()=>key,gateway.request,async(input)=>{
    const url=String(input);calls.push({url,at:now});
    if(url.includes('/search?'))return response({rowCount:10,rows:ids.map((v,i)=>row(v,'CC0','https://ids.si.edu/ids/deliveryService?id=SAAM-'+i))});
    if(url.includes('/content/'))return response(row(decodeURIComponent(url.split('/').at(-1)!)));
    return new Response(new Uint8Array([1,2,3]));
  },gateway.cachedMetadata);
  await client.search('landscape',0,false);
  await Promise.all(ids.map(id=>client.preview(id)));
  assert.equal(calls.length,11);
  assert.equal(calls.filter(c=>c.url.includes('/content/')).length,0);
  assert.equal(calls[10].at-calls[0].at,19500);
  assert.equal(gateway.status().usage.daily,11);
  await client.preview(ids[0]);
  assert.equal(calls.length,11);
  await client.download(ids[0]);
  assert.equal(calls.filter(c=>c.url.includes('/content/')).length,1);
  gateway.clearCache();
  await client.preview(ids[1]);
  assert.equal(calls.filter(c=>c.url.includes('/content/')).length,2);
});
test('Smithsonian budget migration preserves custom settings and metadata pacing',async t=>{
  for(const custom of [false,true]){
    const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(PROVIDER_SCHEMA);
    db.prepare('INSERT INTO provider_settings(id,enabled,per_minute,per_day,images_per_minute) VALUES(?,?,?,?,?)').run('smithsonian',1,custom?5:10,800,8);
    let now=1000000;
    const gateway=new ProviderGateway(db,SMITHSONIAN_POLICY,{now:()=>now,sleep:async ms=>{now+=ms;}},db,()=>key);
    assert.equal(gateway.settings().perMinute,custom?5:40);
    assert.equal(gateway.settings().perDay,custom?800:2000);
    assert.equal(gateway.settings().enabled,true);
    const times:number[]=[];
    const send=async()=>{times.push(now);return Buffer.from('fixture');};
    await gateway.request({url:'https://api.si.edu/openaccess/api/v1.0/search?q=a',kind:'metadata'},send);
    await gateway.request({url:'https://ids.si.edu/ids/deliveryService?id=fixture',kind:'preview'},send);
    await gateway.request({url:'https://api.si.edu/openaccess/api/v1.0/search?q=b',kind:'metadata'},send);
    assert.deepEqual(times,[1000000,1001500,1004500]);
  }
});

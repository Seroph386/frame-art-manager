import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {SmithsonianClient} from '../src/smithsonian.ts';
import {smithsonianCredential} from '../src/provider-credentials.ts';
import {SMITHSONIAN_POLICY} from '../src/provider-gateway.ts';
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

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import sharp from 'sharp';
import {Library} from '../src/library.ts';
import {MET_POLICY} from '../src/provider-gateway.ts';
import {ProviderRegistry,type ArtworkProvider,type ProviderArtwork} from '../src/providers.ts';
import {MetClient} from '../src/met.ts';
import {createServer} from '../src/server.ts';

test('registry isolates provider settings, requests, source IDs and saved artwork',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'provider-registry-'));
  const lib=new Library(root);
  const registry=new ProviderRegistry();
  const png=await sharp({create:{width:16,height:16,channels:3,background:'blue'}}).png().toBuffer();
  const other=await sharp({create:{width:16,height:16,channels:3,background:'red'}}).png().toBuffer();
  const metArtwork:ProviderArtwork={objectId:1,title:'Met fixture',artist:'Fixture',date:'1900',license:'CC0',sourceUrl:'https://www.metmuseum.org/art/collection/search/1',image:'https://images.metmuseum.org/test.png',preview:'https://images.metmuseum.org/test.png'};
  const saved=await lib.add(png,{title:metArtwork.title,artist:metArtwork.artist,source:'met',license:'CC0'},metArtwork);
  const gateway=lib.createProviderGateway({...MET_POLICY,id:'fixture',name:'Fixture museum',metadataHost:'example.org',metadataPrefix:'/api/',imageHost:'images.example.org',imagePrefix:'/art/',ceilings:{perMinute:10,perDay:20,imagesPerMinute:5}});
  const artwork:ProviderArtwork={...metArtwork,title:'Other fixture',sourceUrl:'https://example.org/art/1',image:'https://images.example.org/art/1.png',preview:'https://images.example.org/art/1.png'};
  let calls=0;
  const client:ArtworkProvider={
    async searchAvailable(){calls++;const result={total:1,page:0,items:[artwork],failures:[],excluded:[],inspected:1,nextPage:null};return {pages:[result],result};},
    async preview(){calls++;return other;},
    async download(){calls++;return {artwork,bytes:other};},
    async testConnection(){calls++;}
  };
  registry.register({gateway,client});
  assert.throws(()=>registry.register({gateway,client}),/Duplicate/);
  const app=createServer(lib,new MetClient(async()=>{throw new Error('unexpected Met network request');}),undefined,registry);
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const headers={host:'localhost'};
  const list=await app.inject({url:'/api/providers',headers});
  assert.equal(list.json().items.length,2);
  assert.equal(gateway.settings().enabled,false);
  assert.equal((await app.inject({url:'/api/discover?q=art&provider=fixture',headers})).statusCode,400);
  assert.equal((await app.inject({url:'/api/discover?q=art&provider=unknown',headers})).statusCode,400);
  assert.equal(calls,0);
  assert.equal((await app.inject({method:'PUT',url:'/api/providers/fixture',headers,payload:{...gateway.settings(),enabled:true}})).statusCode,200);
  assert.equal((await app.inject({url:'/api/discover?q=art&provider=fixture',headers})).json().result.items[0].title,'Other fixture');
  assert.deepEqual((await app.inject({url:'/api/discover/1/preview?provider=fixture',headers})).rawPayload,other);
  const beforeImport=calls;
  const [imported,duplicate]=await Promise.all([app.inject({method:'POST',url:'/api/discover/1/save?provider=fixture',headers}),app.inject({method:'POST',url:'/api/discover/1/save?provider=fixture',headers})]);
  assert.equal(duplicate.statusCode,200);assert.equal(duplicate.json().id,imported.json().id);assert.equal(calls,beforeImport+1);
  assert.equal(imported.statusCode,200,imported.body);
  assert.notEqual(imported.json().id,saved.id);
  assert.equal(imported.json().source,'fixture');
  assert.equal(lib.providerImports().length,2);
  assert.deepEqual(lib.metIds(),[1]);
  assert.equal(lib.savedProvider('met',1)?.id,saved.id);
  assert.equal(lib.savedProvider('fixture',1)?.id,imported.json().id);
  const before=calls;
  assert.equal((await app.inject({method:'POST',url:'/api/discover/1/save?provider=fixture',headers})).json().id,imported.json().id);
  assert.equal(calls,before);
  assert.equal((await app.inject({method:'PUT',url:'/api/providers/fixture',headers,payload:{...gateway.settings(),enabled:false}})).statusCode,200);
  assert.deepEqual((await app.inject({url:'/api/discover/1/preview?provider=fixture',headers})).rawPayload,other);
  assert.equal(calls,before);
  await assert.rejects(gateway.request({url:'https://images.example.org/wrong/1.png',kind:'preview'},async()=>other),/Untrusted/);
  assert.equal(lib.provider.settings().enabled,true);
});
test('legacy Met provenance migrates without changing original artwork and membership',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'provider-migrate-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const lib=new Library(root);
  const bytes=await sharp({create:{width:16,height:16,channels:3,background:'green'}}).png().toBuffer();
  const artwork:ProviderArtwork={objectId:42,title:'Legacy',artist:'Fixture',date:'1900',license:'CC0',sourceUrl:'https://www.metmuseum.org/art/collection/search/42',image:'https://images.metmuseum.org/test.png',preview:'https://images.metmuseum.org/test.png'};
  const saved=await lib.add(bytes,{title:artwork.title,artist:artwork.artist,source:'met',license:'CC0'},artwork);
  const group=lib.collections.create({name:'Fixture'});
  lib.collections.changeMembers(group.id,{add:[saved.id],remove:[]});
  lib.close();
  const db=new DatabaseSync(join(root,'catalog.sqlite3'));db.exec('DROP TABLE provider_imports');db.close();
  const reopened=new Library(root);
  try{
    assert.equal(reopened.providerImports()[0].object_id,'42');
    assert.equal(reopened.savedProvider('met',42)?.id,saved.id);
    assert.deepEqual(reopened.original(saved.id)?.bytes,bytes);
    assert.equal(reopened.collections.get(group.id).members[0].artworkId,saved.id);
  }finally{reopened.close();}
});

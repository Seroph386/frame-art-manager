import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {Library} from '../src/library.ts';
import {MET_POLICY} from '../src/provider-gateway.ts';
import {ProviderRegistry,interleaveResults,type ArtworkProvider,type DiscoveryResult,type ProviderArtwork} from '../src/providers.ts';
import {createServer} from '../src/server.ts';
import {MetError} from '../src/met.ts';

const artwork=(name:string,id:number):ProviderArtwork=>({objectId:id,title:name,artist:'Artist',date:'1900',license:'CC0',sourceUrl:'https://example.org/art/'+id,image:'https://images.example.org/'+id+'.jpg',preview:'https://images.example.org/'+id+'.jpg'});
const result=(name:string,page:number):DiscoveryResult=>{
  const p={total:30,page,items:[artwork(name,1),artwork(name+' second',2)],failures:[],excluded:[],inspected:2,nextPage:page+1};
  return {pages:[p],result:p};
};
test('round-robin results preserve provider identity even for equal object IDs',()=>{
  const a=result('A',0),b=result('B',0);
  a.result.items.push(a.result.items[0]);
  const items=interleaveResults([{providerId:'a',page:0,search:a},{providerId:'b',page:0,search:b},{providerId:'c',page:0,error:'Unavailable'}]);
  assert.deepEqual(items.map(i=>i.providerId+':'+i.objectId),['a:1','b:1','a:2','b:2']);
  assert.deepEqual(interleaveResults([]),[]);
});
test('multi-search validates all targets, runs selected providers concurrently, isolates failures and supports independent paging',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'multi-search-'));
  const lib=new Library(root);
  const registry=new ProviderRegistry();
  const calls:{id:string;query:string;page:number;paintings:boolean;maxPages:number}[]=[];
  let release!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  let hold=true;
  const png=await sharp({create:{width:16,height:16,channels:3,background:'blue'}}).png().toBuffer();
  for(const id of ['met','fixture','disabled','unselected']){
    const gateway=id==='met'?lib.provider:lib.createProviderGateway({...MET_POLICY,id,name:id,metadataHost:'example.org',metadataPrefix:'/api/',imageHost:'images.example.org'});
    if(id!=='disabled')gateway.update({...gateway.settings(),enabled:true});
    const client:ArtworkProvider={
      async searchAvailable(query,page=0,paintings=true,maxPages=3){
        calls.push({id,query,page,paintings,maxPages});
        if(id==='fixture')throw new MetError('Fixture rate limited',429);
        if(hold)await barrier;
        return result(id,page);
      },
      async preview(){return png;},
      async download(id:number){return {artwork:artwork(gateway.id,id),bytes:png};},
      async testConnection(){}
    };
    registry.register({gateway,client});
  }
  const app=createServer(lib,undefined,undefined,registry);
  t.after(async()=>{release();await app.close();rmSync(root,{recursive:true,force:true});});
  const headers={host:'localhost'};
  const search=(targets:unknown)=>app.inject({method:'POST',url:'/api/discover/search',headers,payload:{query:'  Monet  ',scope:'paintings',targets}});
  for(const targets of [[],[{providerId:'met',page:0},{providerId:'unknown',page:0}],[{providerId:'met',page:0},{providerId:'met',page:1}],[{providerId:'met',page:-1}],[{providerId:'met',page:833}],['met'],Array.from({length:4},()=>({providerId:'met',page:0}))]){
    assert.equal((await search(targets)).statusCode,400);
  }
  assert.equal(calls.length,0);
  const pending=search([{providerId:'met',page:0},{providerId:'fixture',page:2},{providerId:'disabled',page:0}]);
  // Observe both enabled adapters entering before releasing the slower one.
  for(let i=0;i<100&&calls.length<2;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(calls.length,2);
  assert.equal((await search([{providerId:'met',page:0}])).statusCode,429);
  hold=false;release();
  const response=await pending;
  assert.equal(response.statusCode,200,response.body);
  const rows=response.json().results;
  assert.equal(rows[0].search.result.items[0].title,'met');
  assert.match(rows[1].error,/Fixture rate limited/);
  assert.match(rows[2].error,/disabled/);
  assert.deepEqual(calls.map(c=>c.id),['met','fixture']);
  assert.ok(calls.every(c=>c.query==='Monet'&&c.paintings&&c.maxPages===3));
  const next=await search([{providerId:'met',page:1}]);
  assert.equal(next.json().results[0].search.result.page,1);
  assert.equal(calls.length,3);
  assert.equal(calls[2].id,'met');
  assert.equal((await app.inject({method:'POST',url:'/api/discover/search',headers:{...headers,origin:'https://example.org'},payload:{query:'Monet',scope:'all',targets:[{providerId:'met',page:0}]}})).statusCode,403);
  assert.equal(calls.length,3);
  const saved=await app.inject({method:'POST',url:'/api/discover/1/save?provider=fixture',headers});
  assert.equal(saved.statusCode,200,saved.body);
  assert.equal(lib.savedProvider('fixture',1)?.id,saved.json().id);
  assert.equal(lib.savedProvider('met',1),null);
  const preview=await app.inject({url:'/api/discover/1/preview?provider=fixture',headers});
  assert.deepEqual(preview.rawPayload,png);
});

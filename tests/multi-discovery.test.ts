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
import {createFeed,appendResults,nextTargets,retryTargets} from '../src/discovery-feed.ts';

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
  for(const targets of [[],[{providerId:'met',page:0},{providerId:'unknown',page:0}],[{providerId:'met',page:0},{providerId:'met',page:1}],[{providerId:'met',page:-1}],[{providerId:'met',page:833}],['met'],Array.from({length:9},()=>({providerId:'met',page:0}))]){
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

test('combined feed appends without shifting cards, skips exhausted sources and retries only incomplete pages',()=>{
  const ids=['a','b','c','d','e','f'];
  let feed=createFeed(ids);
  const page=(providerId:string,requested:number,actual:number,objects:number[],nextPage:number|null,failed=false)=>{
    const p={total:100,page:actual,items:objects.map(id=>artwork(providerId,id)),failures:failed?[{objectId:99,message:'temporary'}]:[],excluded:[],inspected:objects.length,nextPage};
    return {providerId,page:requested,search:{pages:[p],result:p}};
  };
  assert.equal(nextTargets(feed).length,6);
  feed=appendResults(feed,[page('a',0,1,[1,2],2),page('b',0,0,[1],null),page('c',0,0,[1],1,true),{providerId:'d',page:0,error:'Unavailable'},page('e',0,0,[1],1),page('f',0,0,[],1)]);
  const keys=()=>feed.items.map(i=>i.providerId+':'+i.objectId);
  const first=keys();
  assert.deepEqual(first,['a:1','b:1','c:1','e:1','a:2']);
  assert.deepEqual(nextTargets(feed),[{providerId:'a',page:2},{providerId:'e',page:1},{providerId:'f',page:1}]);
  assert.deepEqual(retryTargets(feed),[{providerId:'c',page:0},{providerId:'d',page:0}]);
  feed=appendResults(feed,[page('a',2,2,[2,3],null),page('e',1,1,[2],null),page('f',1,1,[],null)]);
  assert.deepEqual(keys(),[...first,'a:3','e:2']);
  assert.deepEqual(nextTargets(feed),[]);
  const before=keys();
  feed=appendResults(feed,[page('c',0,0,[1,99],1),page('d',0,0,[1],null)]);
  assert.deepEqual(keys(),[...before,'c:99','d:1']);
  assert.deepEqual(retryTargets(feed),[]);
  assert.deepEqual(nextTargets(feed),[{providerId:'c',page:1}]);
  const beforeFailure=keys();
  feed=appendResults(feed,[{providerId:'c',page:1,error:'Rate limited'}]);
  assert.deepEqual(keys(),beforeFailure);
  assert.equal(feed.sources.find(s=>s.providerId==='c')?.responded,true);
  assert.deepEqual(retryTargets(feed),[{providerId:'c',page:1}]);
});
test('six-source search remains bounded to three concurrent adapters and returns results in requested order',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'six-source-search-'));
  const lib=new Library(root),registry=new ProviderRegistry();
  const ids=['met','a','b','c','d','e'];
  let running=0,peak=0;
  let release!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  let entered=0;
  for(const id of ids){
    const gateway=id==='met'?lib.provider:lib.createProviderGateway({...MET_POLICY,id,name:id,metadataHost:'example.org',metadataPrefix:'/api/',imageHost:'images.example.org'});
    gateway.update({...gateway.settings(),enabled:true});
    registry.register({gateway,client:{
      async searchAvailable(_query,page=0){running++;entered++;peak=Math.max(peak,running);try{await barrier;return result(id,page);}finally{running--;}},
      async preview(){return Buffer.from('');},async download(){return {artwork:artwork(id,1),bytes:Buffer.from('')};},async testConnection(){}
    }});
  }
  const app=createServer(lib,undefined,undefined,registry);
  t.after(async()=>{release();await app.close();rmSync(root,{recursive:true,force:true});});
  const pending=app.inject({method:'POST',url:'/api/discover/search',headers:{host:'localhost'},payload:{query:'Monet',scope:'all',targets:ids.map(providerId=>({providerId,page:0}))}});
  for(let i=0;i<100&&entered<3;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(entered,3);
  release();
  const response=await pending;
  assert.equal(response.statusCode,200,response.body);
  assert.equal(entered,6);assert.equal(peak,3);
  assert.deepEqual(response.json().results.map((r:{providerId:string})=>r.providerId),ids);
});

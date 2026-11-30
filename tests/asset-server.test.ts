import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import sharp from 'sharp';
import {Library} from '../src/library.ts';
import {createServer} from '../src/server.ts';
import {createAssetServer} from '../src/asset-server.ts';
import {DEFAULT_RECIPE} from '../src/preparation.ts';

test('asset tokens are one-time secrets, persisted as digests, revocable and local-admin only',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'asset-token-'));
  const lib=new Library(root),admin=createServer(lib),assets=createAssetServer(lib);
  t.after(async()=>{await assets.close();await admin.close();rmSync(root,{recursive:true,force:true});});
  const headers={host:'localhost'};
  const create=await admin.inject({method:'POST',url:'/api/asset-tokens',headers,payload:{name:'Display'}});
  assert.equal(create.statusCode,201,create.body);
  assert.match(create.headers['cache-control'] as string,/no-store/);
  const token=create.json();
  assert.match(token.token,/^fam_[A-Za-z0-9_-]{43}$/);
  const auth={authorization:'Bearer '+token.token,host:'assets.example.org'};
  const listed=await admin.inject({url:'/api/asset-tokens',headers});
  assert.equal(listed.json().items[0].id,token.id);
  assert.ok(!listed.body.includes(token.token));assert.ok(!listed.body.includes('digest'));
  const db=new DatabaseSync(join(root,'catalog.sqlite3'));
  try{const row=db.prepare('SELECT * FROM asset_tokens').get()!;assert.match(String(row.digest),/^[a-f0-9]{64}$/);assert.ok(!JSON.stringify(row).includes(token.token));}finally{db.close();}
  const reopened=new Library(root);
  try{assert.equal(reopened.assetTokens.accepts(auth.authorization),true);}finally{reopened.close();}
  assert.equal((await admin.inject({url:'/api/asset-tokens',headers:{host:'assets.example.org'}})).statusCode,403);
  assert.equal((await admin.inject({method:'POST',url:'/api/asset-tokens',headers:{...headers,origin:'https://bad.example'},payload:{name:'Blocked'}})).statusCode,403);
  assert.equal((await assets.inject({url:'/api/v1/assets'})).statusCode,401);
  assert.equal((await assets.inject({url:'/api/v1/assets',headers:{authorization:'Bearer invalid'}})).statusCode,401);
  assert.equal((await assets.inject({url:'/api/v1/assets?token='+token.token})).statusCode,401);
  assert.equal((await assets.inject({url:'/api/v1/assets',headers:auth})).statusCode,200);
  assert.equal((await assets.inject({url:'/api/v1/assets',headers:{...auth,origin:'https://bad.example'}})).statusCode,403);
  for(const url of ['/','/api/asset-tokens','/api/providers','/api/artwork','/api/collections','/api/discover','/assets/main.js']){
    assert.equal((await assets.inject({url,headers:auth})).statusCode,404,url);
  }
  assert.equal((await assets.inject({method:'POST',url:'/api/asset-tokens',headers:auth,payload:{name:'Bad'}})).statusCode,405);
  assert.equal((await admin.inject({method:'DELETE',url:'/api/asset-tokens/'+token.id,headers})).statusCode,200);
  assert.equal((await assets.inject({url:'/api/v1/assets',headers:auth})).statusCode,401);
});
test('approved asset API exposes only approved derivatives, filters and paginates, and checks integrity and revocation',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'approved-assets-'));
  const lib=new Library(root),assets=createAssetServer(lib);
  t.after(async()=>{await assets.close();lib.close();rmSync(root,{recursive:true,force:true});});
  const token=lib.assetTokens.create({name:'Fixture'});
  const headers={authorization:'Bearer '+token.token};
  const original=await sharp({create:{width:128,height:128,channels:3,background:'green'}}).png().toBuffer();
  const second=await sharp({create:{width:128,height:128,channels:3,background:'blue'}}).png().toBuffer();
  const a=await lib.add(original,{title:'Approved fixture',artist:'Artist',source:'personal',license:'unknown'});
  const b=await lib.add(second,{title:'Private draft',artist:'',source:'personal',license:'unknown'});
  async function prepare(id:string,width:number,height:number){
    const recipe={...DEFAULT_RECIPE,width,height};
    const preview=await lib.preview(id,recipe);
    return lib.prepare(id,recipe,preview.details.sha256);
  }
  const d=await prepare(a.id,128,128),hd=await prepare(a.id,1920,1080),draft=await prepare(b.id,128,128);
  lib.approve(d.id,true);lib.approve(hd.id,true);
  const group=lib.collections.create({name:'Ready'}),privateGroup=lib.collections.create({name:'Private'});
  lib.collections.changeMembers(group.id,{add:[a.id,b.id],remove:[]});
  lib.collections.changeMembers(privateGroup.id,{add:[b.id],remove:[]});
  const get=(url:string)=>assets.inject({url,headers});
  const first=await get('/api/v1/assets?limit=1');
  assert.equal(first.statusCode,200,first.body);
  const one=first.json();assert.equal(one.items.length,1);assert.ok(one.nextCursor);
  const two=(await get('/api/v1/assets?limit=1&cursor='+one.nextCursor)).json();
  assert.equal(two.items.length,1);assert.equal(two.nextCursor,null);
  assert.deepEqual([one.items[0].id,two.items[0].id].sort(),[d.id,hd.id].sort());
  assert.ok(!first.body.includes('Private draft'));assert.ok(!first.body.includes(root));assert.ok(!first.body.includes('recipe'));
  assert.equal((await get('/api/v1/assets?profile=landscape-hd')).json().items[0].id,hd.id);
  assert.deepEqual((await get('/api/v1/assets?profile=custom')).json().items.map((v:{id:string})=>v.id),[d.id]);
  assert.equal((await get('/api/v1/assets?width=128&height=128')).json().items[0].id,d.id);
  for(const q of ['limit=101','limit=0','cursor=bad','width=abc','profile=bad','profile=landscape-hd&width=128','collection=bad','token=bad','limit=1&limit=2']){
    assert.equal((await get('/api/v1/assets?'+q)).statusCode,400,q);
  }
  const collections=(await get('/api/v1/collections')).json();
  assert.deepEqual(collections.items.map((v:{id:string})=>v.id),[group.id]);
  assert.equal(collections.items[0].artworkCount,1);assert.equal(collections.items[0].assetCount,2);
  assert.equal((await get('/api/v1/collections/'+group.id+'/assets')).json().items.length,2);
  assert.equal((await get('/api/v1/collections/'+privateGroup.id+'/assets')).json().items.length,0);
  for(const id of [draft.id,a.id,'0'.repeat(64),'bad']){
    for(const suffix of ['','/image','/thumbnail'])assert.equal((await get('/api/v1/assets/'+id+suffix)).statusCode,404);
  }
  const meta=(await get('/api/v1/assets/'+hd.id)).json();
  assert.equal(meta.sha256,hd.sha256);assert.equal(meta.profile,'landscape-hd');
  const image=await get(meta.downloadPath);
  assert.equal(image.statusCode,200);assert.deepEqual(image.rawPayload,lib.preparedImage(hd.id)?.bytes);
  assert.match(image.headers['cache-control'] as string,/no-store/);
  const thumbnail=await get(meta.thumbnailPath);
  assert.equal(thumbnail.statusCode,200,thumbnail.body);
  const size=await sharp(thumbnail.rawPayload).metadata();
  assert.equal(size.width,512);assert.equal(size.height,288);
  lib.approve(hd.id,false);
  assert.equal((await get(meta.downloadPath)).statusCode,404);
  assert.equal((await get(meta.thumbnailPath)).statusCode,404);
  assert.equal((await get('/api/v1/assets/'+hd.id)).statusCode,404);
  assert.equal((await get('/api/v1/assets')).json().items.length,1);
  writeFileSync(join(root,'prepared',d.id+'.jpg'),Buffer.from('corrupt'));
  const corrupt=await get('/api/v1/assets/'+d.id+'/image');
  assert.equal(corrupt.statusCode,500);assert.ok(!corrupt.body.includes(root));
});
test('asset listener enforces a global bounded request budget including invalid credentials',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'asset-rate-'));
  const lib=new Library(root),app=createAssetServer(lib);
  t.after(async()=>{await app.close();lib.close();rmSync(root,{recursive:true,force:true});});
  for(let i=0;i<120;i++)assert.equal((await app.inject({url:'/api/v1/assets'})).statusCode,401);
  const blocked=await app.inject({url:'/api/v1/assets'});
  assert.equal(blocked.statusCode,429);assert.ok(Number(blocked.headers['retry-after'])>0);
});

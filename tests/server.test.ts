import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { Library } from '../src/library.ts';
import { MetClient } from '../src/met.ts';
import { createServer } from '../src/server.ts';

test('API discovers, saves, serves unchanged originals, deduplicates and imports', async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'frame-art-web-'));
  const png = await sharp({ create: { width: 16, height: 9, channels: 3, background: '#769f92' } }).png().toBuffer();
  const image = 'https://images.metmuseum.org/test.png';
  const museum = new MetClient(async url => {
    const path = String(url);
    if (path.includes('/search?')) return Response.json({ total: 1, objectIDs: [1] });
    if (path === image) return new Response(new Uint8Array(png));
    return Response.json({ objectID: 1, isPublicDomain: true, primaryImage: image, title: 'Fixture', artistDisplayName: 'Test' });
  });
  const app = createServer(new Library(root), museum);
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const headers = { host: 'localhost' };
  const search = await app.inject({url:'/api/discover?q=winter',headers});
  assert.equal(search.statusCode,200);
  assert.equal(search.json().result.items.length,1);
  const save = await app.inject({method:'POST',url:'/api/discover/1/save',headers});
  assert.equal(save.statusCode,200);
  const id = save.json().id;
  assert.equal((await app.inject({method:'POST',url:'/api/discover/1/save',headers})).statusCode,200);
  const original = await app.inject({url:'/api/artwork/'+id+'/original',headers});
  assert.deepEqual(original.rawPayload,png);
  const local = await app.inject({method:'POST',url:'/api/import?title=Test&decorative=yes',headers:{...headers,'content-type':'image/png'},payload:png});
  assert.equal(local.statusCode,200);
  const list = (await app.inject({url:'/api/artwork',headers})).json();
  assert.equal(list.items.length,1);
  assert.deepEqual(list.savedMetIds,[1]);
  const bad = await app.inject({method:'POST',url:'/api/import?title=Bad&decorative=yes',headers:{...headers,'content-type':'image/png'},payload:Buffer.from('bad')});
  assert.equal(bad.statusCode,400);
  const unconfirmed = await app.inject({method:'POST',url:'/api/import?title=Test',headers:{...headers,'content-type':'image/png'},payload:png});
  assert.equal(unconfirmed.statusCode,400);
  assert.equal((await app.inject({url:'/api/artwork',headers:{host:'example.org'}})).statusCode,403);
  assert.equal((await app.inject({method:'POST',url:'/api/discover/1/save',headers:{...headers,origin:'https://example.org'}})).statusCode,403);
  assert.equal((await app.inject({url:'/api/discover?page=-1&q=test',headers})).statusCode,400);
});
test('fresh library rejects protected root and persists imports across reopen', async t=>{
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'frame-art-persist-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  assert.throws(()=>new Library(join(root,'bins')),/Protected/);
  const bytes=await sharp({create:{width:8,height:8,channels:3,background:'blue'}}).jpeg().toBuffer();
  const library=new Library(root);
  const saved=await library.add(bytes,{title:'Original',artist:'',source:'personal',license:'unknown'});
  library.close();
  const reopened=new Library(root);
  try{assert.equal(reopened.list().length,1);assert.deepEqual(reopened.original(saved.id)?.bytes,bytes);}finally{reopened.close();}
});

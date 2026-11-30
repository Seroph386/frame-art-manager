import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { DEFAULT_RECIPE, geometry, parseRecipe, prepareImage, TARGET_BYTES } from '../src/preparation.ts';
import { Library } from '../src/library.ts';
import { createServer } from '../src/server.ts';

const recipe = { ...DEFAULT_RECIPE, width: 128, height: 64, allowUpscale: false };
const source = () => sharp({ create: { width: 256, height: 192, channels: 3, background: '#8f5544' } }).png().toBuffer();

test('generic crop geometry honors placement and border', () => {
  const r = parseRecipe({ ...recipe, fit: 'cover', x: 0, y: 100, border: 0 });
  const g = geometry(256, 192, r);
  assert.deepEqual(g.crop, { left: 0, top: 64, width: 256, height: 128 });
  assert.equal(g.imageWidth, 128);
  assert.equal(g.imageHeight, 64);
  const contain = geometry(64, 32, parseRecipe({ ...recipe, x: 100, y: 0, border: 0 }));
  assert.equal(contain.imageWidth, 64);
  assert.equal(contain.imageHeight, 32);
  assert.equal(contain.left, 64);
  assert.equal(contain.top, 0);
  assert.throws(() => geometry(64, 32, { ...recipe, fit: 'cover' }), /upscaling/);
});
test('validates dimensions, color, quality, fit and placement', () => {
  for (const bad of [{width:4097},{height:0},{border:1},{quality:101},{matte:'url(http://example.org)'},{fit:'stretch'},{x:-1},{grayscale:'yes'}]) {
    assert.throws(() => parseRecipe({...recipe,...bad}), /Invalid/);
  }
  assert.throws(() => parseRecipe(null), /Invalid/);
});
test('renders exact bounded baseline JPEG, keeps source bytes and normalizes EXIF orientation', async () => {
  const input = await source();
  const digest = createHash('sha256').update(input).digest('hex');
  const result = await prepareImage(input, { ...recipe, grayscale: true, matte: '#ffffff' });
  const metadata = await sharp(result.bytes).metadata();
  assert.equal(metadata.width,128);
  assert.equal(metadata.height,64);
  assert.equal(metadata.format,'jpeg');
  assert.equal(metadata.isProgressive,false);
  assert.equal(metadata.channels,3);
  assert.equal(metadata.space,'srgb');
  assert.ok(result.bytes.length <= TARGET_BYTES);
  assert.equal(createHash('sha256').update(input).digest('hex'),digest);
  const {data} = await sharp(result.bytes).raw().toBuffer({resolveWithObject:true});
  const center = (32 * 128 + 64) * 3;
  assert.ok(Math.abs(data[center]-data[center+1])<=2 && Math.abs(data[center+1]-data[center+2])<=2);
  assert.ok(data[center] > 50 && data[center] < 150);
  const oriented = await sharp(input).jpeg().withMetadata({orientation:6}).toBuffer();
  const rotated = await prepareImage(oriented, recipe);
  assert.equal(rotated.sourceWidth,192);
  assert.equal(rotated.sourceHeight,256);
  assert.equal((await sharp(rotated.bytes).metadata()).orientation,undefined);
});
test('studio persists distinct versions, gates downloads on approval, and preserves original', async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'frame-art-studio-'));
  const library = new Library(root);
  const app = createServer(library);
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const bytes = await source();
  const art = await library.add(bytes,{title:'Synthetic',artist:'Fixture',source:'personal',license:'unknown'});
  const headers = {host:'localhost'};
  const base = '/api/artwork/'+art.id;
  const profiles = await app.inject({url:'/api/preparation/profiles',headers});
  assert.equal(profiles.statusCode,200);
  assert.equal(profiles.json().presets[0].width,3840);
  const previewRecipe = async (payload: object) => app.inject({method:'POST',url:base+'/prepare/preview',headers,payload});
  const prepare = async (payload: object) => {
    const preview = await previewRecipe(payload);
    if (preview.statusCode !== 200) return preview;
    const metadata = JSON.parse(String(preview.headers['x-preparation-metadata']));
    return app.inject({method:'POST',url:base+'/prepare',headers,payload:{recipe:payload,sha256:metadata.sha256}});
  };
  const transient = await previewRecipe(recipe);
  assert.equal(transient.statusCode,200,transient.body);
  assert.equal((await previewRecipe({...recipe,zoom:125})).statusCode,200);
  assert.equal((await app.inject({url:base+'/derivatives',headers})).json().items.length,0);
  assert.deepEqual(readdirSync(join(root,'prepared')),[]);
  assert.equal((await app.inject({method:'POST',url:base+'/prepare',headers,payload:{recipe,sha256:'0'.repeat(64)}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:base+'/prepare',headers,payload:recipe})).statusCode,400);
  const response = await prepare(recipe);
  assert.equal(response.statusCode,200,response.body);
  const draft = response.json();
  assert.equal(draft.approved,false);
  assert.equal(draft.artworkId,art.id);
  assert.equal((await prepare(recipe)).json().id,draft.id);
  const other = await prepare({...recipe,fit:'cover'});
  assert.equal(other.statusCode,200,other.body);
  assert.notEqual(other.json().id,draft.id);
  assert.equal((await prepare({...recipe,width:9999})).statusCode,400);
  const path = '/api/derivatives/'+draft.id;
  const preview = await app.inject({url:path+'/preview',headers});
  assert.equal(preview.statusCode,200);
  assert.equal(createHash('sha256').update(preview.rawPayload).digest('hex'),draft.sha256);
  assert.equal((await app.inject({url:path+'/download',headers})).statusCode,403);
  assert.equal((await app.inject({method:'POST',url:path+'/approval',headers,payload:{approved:'yes'}})).statusCode,400);
  const approval = await app.inject({method:'POST',url:path+'/approval',headers,payload:{approved:true}});
  assert.equal(approval.json().approved,true);
  assert.equal((await app.inject({method:'DELETE',url:path,headers})).statusCode,400);
  const download = await app.inject({url:path+'/download',headers});
  assert.equal(download.statusCode,200);
  assert.deepEqual(download.rawPayload,preview.rawPayload);
  assert.equal((await app.inject({method:'POST',url:path+'/approval',headers,payload:{approved:false}})).json().approved,false);
  assert.equal((await app.inject({url:path+'/download',headers})).statusCode,403);
  assert.equal((await app.inject({url:base+'/derivatives',headers})).json().items.length,2);
  assert.deepEqual(readFileSync(join(root,'originals',art.id+'.png')),bytes);
  assert.equal((await app.inject({method:'DELETE',url:path,headers})).statusCode,200);
  assert.equal(existsSync(join(root,'prepared',draft.id+'.jpg')),false);
  assert.equal((await app.inject({url:path+'/preview',headers})).statusCode,404);
  assert.deepEqual(readFileSync(join(root,'originals',art.id+'.png')),bytes);
  const reopened = new Library(root);
  try { assert.equal(reopened.derivatives(art.id).length,1); assert.ok(reopened.preparedImage(other.json().id)); } finally { reopened.close(); }
});
test('real 4K output uses a matte instead of upscaling a small source', async () => {
  const result = await prepareImage(await source(), {...DEFAULT_RECIPE, allowUpscale:false});
  assert.equal(result.geometry.imageWidth,256);
  assert.equal(result.geometry.imageHeight,192);
  assert.ok(result.bytes.length <= TARGET_BYTES);
  const meta = await sharp(result.bytes).metadata();
  assert.deepEqual([meta.width,meta.height],[3840,2160]);
});

test('independent trim, zoom, asymmetric matte and explicit upscaling', async () => {
  const r = parseRecipe({...DEFAULT_RECIPE,width:200,height:120,fit:'contain',allowUpscale:false,trim:{left:10,right:20,top:10,bottom:20},zoom:200,matteEdges:{left:10,right:30,top:5,bottom:15}});
  const g = geometry(400,200,r);
  assert.deepEqual(g.crop,{left:110,top:55,width:140,height:70});
  assert.equal(g.imageWidth,140);
  assert.equal(g.imageHeight,70);
  assert.deepEqual([g.left,g.right,g.top,g.bottom],[20,40,20,30]);
  assert.equal(g.upscaled,false);
  assert.throws(()=>parseRecipe({...r,matteEdges:{left:100,right:100,top:0,bottom:0}}),/Invalid/);
  assert.throws(()=>parseRecipe({...r,zoom:301}),/Invalid/);
  assert.throws(()=>parseRecipe({...r,trim:{left:46,right:0,top:0,bottom:0}}),/Invalid/);
  const scaled = await prepareImage(await source(),{...DEFAULT_RECIPE,width:384,height:256,fit:'cover',zoom:150,allowUpscale:true});
  assert.equal(scaled.geometry.upscaled,true);
  assert.deepEqual([(await sharp(scaled.bytes).metadata()).width,(await sharp(scaled.bytes).metadata()).height],[384,256]);
});
test('trim removes a synthetic photographed frame on all four sides', async () => {
  const framed = await sharp({create:{width:200,height:160,channels:3,background:'#008000'}})
    .extend({left:20,right:20,top:20,bottom:20,background:'#ff0000'}).png().toBuffer();
  const r = {...DEFAULT_RECIPE,width:160,height:128,fit:'cover' as const,trim:{left:10,right:10,top:10,bottom:10},zoom:105};
  const result = await prepareImage(framed,r);
  const {data,info} = await sharp(result.bytes).raw().toBuffer({resolveWithObject:true});
  for(const [x,y] of [[0,0],[info.width-1,0],[0,info.height-1],[info.width-1,info.height-1]]) {
    const i=(y*info.width+x)*3;
    assert.ok(data[i]<25 && data[i+1]>100 && data[i+2]<25);
  }
});
test('old recipes remain readable with neutral defaults', () => {
  const {zoom,trim,matteEdges,allowUpscale,...legacy} = DEFAULT_RECIPE;
  assert.deepEqual(parseRecipe(legacy),{...DEFAULT_RECIPE,allowUpscale:false});
});

test('new editor defaults resize a smaller source to a 4K display, preserving composition', async () => {
  const result = await prepareImage(await source(), DEFAULT_RECIPE);
  assert.equal(result.geometry.upscaled,true);
  assert.deepEqual([result.geometry.imageWidth,result.geometry.imageHeight],[2880,2160]);
  assert.deepEqual([result.geometry.left,result.geometry.right],[480,480]);
  const meta = await sharp(result.bytes).metadata();
  assert.deepEqual([meta.width,meta.height],[3840,2160]);
  const cover = geometry(1920,1080,{...DEFAULT_RECIPE,fit:'cover'});
  assert.equal(cover.upscaled,true);
  assert.deepEqual([cover.imageWidth,cover.imageHeight],[3840,2160]);
  assert.equal(geometry(7680,4320,{...DEFAULT_RECIPE,fit:'cover'}).upscaled,false);
});

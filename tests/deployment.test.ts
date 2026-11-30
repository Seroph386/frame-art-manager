import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deploymentConfig,adminRequestAllowed,adminAuthenticated} from '../src/deployment.ts';
import {Library} from '../src/library.ts';
import {createServer} from '../src/server.ts';
import {createAssetServer} from '../src/asset-server.ts';

test('deployment defaults stay local and network administration requires explicit exact origins',()=>{
  const local=deploymentConfig({});
  assert.equal(local.adminHost,'127.0.0.1');assert.equal(local.adminPort,8080);
  assert.equal(local.assetHost,'127.0.0.1');assert.equal(local.assetPort,null);
  assert.deepEqual(local.access.origins,[]);
  for(const env of [
    {FRAME_ART_ADMIN_BIND:'0.0.0.0'},
    {FRAME_ART_ADMIN_BIND:'::'},
    {FRAME_ART_ADMIN_ORIGINS:'*'},
    {FRAME_ART_ADMIN_ORIGINS:'https://example.org/'},
    {FRAME_ART_ADMIN_ORIGINS:'https://example.org/path'},
    {FRAME_ART_ADMIN_ORIGINS:'https://user:pass@example.org'},
    {FRAME_ART_ASSET_PORT:'8080'},
    {FRAME_ART_ASSET_PORT:'65536'},
    {PORT:'invalid'},
    {FRAME_ART_ADMIN_USER:'admin'}
  ])assert.throws(()=>deploymentConfig(env));
  const c=deploymentConfig({FRAME_ART_ADMIN_BIND:'0.0.0.0',FRAME_ART_ADMIN_ORIGINS:'https://art.example.org,http://192.168.1.20:8080',FRAME_ART_ASSET_BIND:'0.0.0.0',FRAME_ART_ASSET_PORT:'8081'});
  assert.equal(c.assetPort,8081);
  assert.equal(adminRequestAllowed(c.access,'art.example.org','https://art.example.org','POST', 'same-origin'),true);
  assert.equal(adminRequestAllowed(c.access,'art.example.org',undefined,'POST',undefined),false);
  assert.equal(adminRequestAllowed(c.access,'art.example.org','http://art.example.org','POST',undefined),false);
  assert.equal(adminRequestAllowed(c.access,'art.example.org','http://192.168.1.20:8080','POST',undefined),false);
  assert.equal(adminRequestAllowed(c.access,'art.example.org',undefined,'GET','cross-site'),false);
  assert.equal(adminRequestAllowed(c.access,'evil.example.org',undefined,'GET',undefined),false);
  assert.equal(adminRequestAllowed(c.access,'localhost:8080',undefined,'GET',undefined),true);
});
test('LAN mode uses explicit host/origin checks and optional authentication is separate from asset credentials',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'frame-art-deployment-'));
  const file=join(root,'password');
  const password='synthetic-test-password';
  writeFileSync(file,password+'\n',{mode:0o600});
  const env={FRAME_ART_ADMIN_BIND:'0.0.0.0',FRAME_ART_ADMIN_ORIGINS:'https://art.example.org'};
  const c=deploymentConfig({...env,FRAME_ART_ADMIN_USER:'admin',FRAME_ART_ADMIN_PASSWORD_FILE:file});
  assert.throws(()=>deploymentConfig({...env,FRAME_ART_ADMIN_ORIGINS:'http://art.example.org',FRAME_ART_ADMIN_USER:'admin',FRAME_ART_ADMIN_PASSWORD_FILE:file}),/HTTPS/);
  const auth='Basic '+Buffer.from('admin:'+password).toString('base64');
  assert.equal(adminAuthenticated(c.access,auth),true);
  assert.equal(adminAuthenticated(c.access,'Basic '+Buffer.from('admin:incorrect').toString('base64')),false);
  const lib=new Library(join(root,'library'));
  const admin=createServer(lib,undefined,undefined,undefined,c.access),assets=createAssetServer(lib);
  t.after(async()=>{await assets.close();await admin.close();rmSync(root,{recursive:true,force:true});});
  const headers={host:'art.example.org',authorization:auth};
  assert.equal((await admin.inject({url:'/healthz',headers:{host:'127.0.0.1:8080'}})).statusCode,200);
  assert.equal((await admin.inject({url:'/api/artwork',headers:{host:'art.example.org'}})).statusCode,401);
  assert.equal((await admin.inject({url:'/api/artwork',headers})).statusCode,200);
  assert.equal((await admin.inject({url:'/api/artwork',headers:{...headers,host:'evil.example.org','x-forwarded-host':'art.example.org'}})).statusCode,403);
  assert.equal((await admin.inject({method:'POST',url:'/api/asset-tokens',headers,payload:{name:'Blocked'}})).statusCode,403);
  assert.equal((await admin.inject({method:'POST',url:'/api/asset-tokens',headers:{...headers,origin:'https://other.example.org'},payload:{name:'Blocked'}})).statusCode,403);
  const token=await admin.inject({method:'POST',url:'/api/asset-tokens',headers:{...headers,origin:'https://art.example.org'},payload:{name:'Display'}});
  assert.equal(token.statusCode,201,token.body);
  assert.equal((await assets.inject({url:'/api/v1/assets',headers:{authorization:auth}})).statusCode,401);
  const bearer='Bearer '+token.json().token;
  assert.equal((await assets.inject({url:'/api/v1/assets',headers:{authorization:bearer}})).statusCode,200);
  assert.equal((await admin.inject({url:'/api/artwork',headers:{host:'art.example.org',authorization:bearer}})).statusCode,401);
  for(let i=0;i<28;i++)assert.equal((await admin.inject({url:'/api/artwork',headers:{host:'art.example.org'}})).statusCode,401);
  assert.equal((await admin.inject({url:'/api/artwork',headers})).statusCode,429);
  assert.equal((await admin.inject({url:'/healthz',headers:{host:'127.0.0.1:8080'}})).statusCode,200);
});
test('trusted LAN administration without login is explicitly opt-in',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'frame-art-lan-'));
  const lib=new Library(root);
  const config=deploymentConfig({FRAME_ART_ADMIN_BIND:'0.0.0.0',FRAME_ART_ADMIN_ORIGINS:'http://art.example.org'});
  const app=createServer(lib,undefined,undefined,undefined,config.access);
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  assert.equal((await app.inject({url:'/api/artwork',headers:{host:'art.example.org'}})).statusCode,200);
  assert.equal((await app.inject({method:'POST',url:'/api/asset-tokens',headers:{host:'art.example.org',origin:'http://art.example.org'},payload:{name:'Display'}})).statusCode,201);
  assert.equal((await app.inject({url:'/api/artwork',headers:{host:'unknown.example.org'}})).statusCode,403);
});

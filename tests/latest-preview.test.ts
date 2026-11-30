import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LatestPreview } from '../src/latest-preview.ts';

function harness() {
  let timer: (() => void) | null = null;
  const calls: {input: string; resolve: (value: string) => void; reject: (error: Error) => void}[] = [];
  const shown: string[] = [];
  const errors: unknown[] = [];
  const controller = new LatestPreview<string,string>(
    input => new Promise((resolve,reject) => calls.push({input,resolve,reject})),
    output => shown.push(output),
    error => errors.push(error),
    250,
    (callback,ms) => { assert.equal(ms,250); timer=callback; return () => { if(timer===callback)timer=null; }; },
  );
  return {controller,calls,shown,errors,fire:()=>{const fn=timer;timer=null;fn?.();}};
}
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
test('rapid editor changes are debounced; only latest recipe renders', async () => {
  const h=harness();
  h.controller.schedule('1');h.controller.schedule('2');h.controller.schedule('3');
  assert.equal(h.calls.length,0);
  h.fire();
  assert.deepEqual(h.calls.map(c=>c.input),['3']);
  h.calls[0].resolve('preview 3');await flush();
  assert.deepEqual(h.shown,['preview 3']);
  h.controller.dispose();
});
test('in-flight work is serialized and outdated output is ignored', async () => {
  const h=harness();
  h.controller.schedule('1');h.fire();
  h.controller.schedule('2');h.fire();
  h.controller.schedule('3');h.fire();
  assert.equal(h.calls.length,1);
  h.calls[0].resolve('old');await flush();
  assert.deepEqual(h.shown,[]);
  assert.deepEqual(h.calls.map(c=>c.input),['1','3']);
  h.calls[1].resolve('current');await flush();
  assert.deepEqual(h.shown,['current']);
  h.controller.dispose();
});
test('old failures are suppressed; current failure can be retried', async () => {
  const h=harness();
  h.controller.schedule('old');h.fire();
  h.controller.schedule('new');h.fire();
  h.calls[0].reject(new Error('obsolete'));await flush();
  assert.deepEqual(h.errors,[]);
  const error=new Error('current failure');
  h.calls[1].reject(error);await flush();
  assert.deepEqual(h.errors,[error]);
  h.controller.schedule('new');h.fire();
  h.calls[2].resolve('retry result');await flush();
  assert.deepEqual(h.shown,['retry result']);
  h.controller.dispose();
});
test('selecting a saved version or leaving the editor invalidates pending previews', async () => {
  const h=harness();
  h.controller.schedule('pending');h.controller.cancel();h.fire();
  assert.equal(h.calls.length,0);
  h.controller.schedule('running');h.fire();
  h.controller.cancel();
  h.calls[0].resolve('stale');await flush();
  assert.deepEqual(h.shown,[]);
  h.controller.schedule('last');h.fire();h.controller.dispose();
  h.calls[1].resolve('after unmount');await flush();
  h.controller.schedule('ignored');h.fire();
  assert.deepEqual(h.shown,[]);
  assert.equal(h.calls.length,2);
});

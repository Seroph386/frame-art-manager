import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MetClient, MetError } from '../src/met.ts';

const image = 'https://images.metmuseum.org/example.jpg';
function item(id: number, overrides: Record<string, unknown> = {}) {
  return { objectID: id, isPublicDomain: true, primaryImage: image, title: 'Test artwork', ...overrides };
}
function mock(handler: (url: string, init?: RequestInit) => Response): typeof fetch {
  return async (url, init) => handler(String(url), init);
}

test('search URL, pagination, headers and public-domain filtering', async () => {
  const met = new MetClient(mock((url, init) => {
    assert.equal(init?.redirect, 'error');
    if (url.includes('/search?')) {
      assert.ok(url.endsWith('?q=Claude%20Monet&hasImages=true&departmentId=11&offset=12&limit=12'));
      assert.equal(new Headers(init?.headers).get('accept'), 'application/json');
      return Response.json({ total: 30, objectIDs: [1, 2, 3, 1] });
    }
    if (url.endsWith('/1')) return Response.json(item(1));
    if (url.endsWith('/2')) return Response.json(item(2, { isPublicDomain: false }));
    return Response.json(item(3, { primaryImage: 'https://images.metmuseum.org.evil.test/a' }));
  }));
  const result = await met.search('Claude Monet', 1);
  assert.equal(result.total, 30);
  assert.deepEqual(result.items.map(a => a.objectId), [1]);
  assert.equal(result.items[0].license, 'CC0');
  assert.equal(result.items[0].preview, image);
});

test('403 is surfaced, not retried', async () => {
  let calls = 0;
  const met = new MetClient(mock(() => { calls++; return new Response('Forbidden', { status: 403 }); }));
  await assert.rejects(met.search('Monet'), (err: unknown) => err instanceof MetError && err.status === 403);
  assert.equal(calls, 1);
});

test('invalid response and invalid search are rejected', async () => {
  const met = new MetClient(mock(() => Response.json({ total: 'wrong', objectIDs: [] })));
  await assert.rejects(met.search('Monet'), /Invalid search response/);
  await assert.rejects(met.search(''), /Invalid search/);
});

test('object request failures are distinct from ineligible artwork', async () => {
  const met = new MetClient(mock(url => url.includes('/search?') ? Response.json({ total: 2, objectIDs: [1, 2] }) :
    url.endsWith('/1') ? new Response(null, { status: 503 }) : Response.json(item(2, { isPublicDomain: false }))));
  const result = await met.search('art');
  assert.deepEqual(result.items, []);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].objectId, 1);
});

test('download checks rights again and preserves original bytes', async () => {
  const bytes = Buffer.from([1, 2, 3]);
  const met = new MetClient(mock((url, init) => {
    if (url === image) {
      assert.equal(new Headers(init?.headers).get('accept'), 'image/*');
      return new Response(bytes);
    }
    return Response.json(item(url.endsWith('/1') ? 1 : 2, { isPublicDomain: url.endsWith('/1') }));
  }));
  assert.deepEqual((await met.download(1)).bytes, bytes);
  await assert.rejects(met.download(2), /No verified public-domain/);
});

test('oversized responses are rejected', async () => {
  const met = new MetClient(mock(() => new Response('x', { headers: { 'content-length': '3000000' } })));
  await assert.rejects(met.search('Monet'), /size limit/);
});

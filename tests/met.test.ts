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

test('search accounts for exclusions without weakening eligibility', async () => {
  const met = new MetClient(mock(url => {
    if (url.includes('/search?')) return Response.json({ total: 5, objectIDs: [1, 2, 3, 4, 5] });
    const id = Number(url.split('/').pop());
    if (id === 4) return new Response(null, { status: 404 });
    if (id === 5) return Response.json(item(99));
    return Response.json(item(id, id === 1 ? { isPublicDomain: false } : id === 2 ? { primaryImage: '' } : { primaryImage: 'https://example.org/a.jpg' }));
  }));
  const result = await met.search('Monet');
  assert.equal(result.inspected, 5);
  assert.deepEqual(result.excluded.map(a => a.reason), ['not_public_domain', 'missing_primary_image', 'unsupported_image_url', 'not_found']);
  assert.equal(result.failures.length, 1);
  assert.equal(result.items.length, 0);
  assert.equal(result.nextPage, null);
});

test('bounded discovery advances past empty raw pages and stops at eligible artwork', async () => {
  const offsets: string[] = [];
  const met = new MetClient(mock(url => {
    if (url.includes('/search?')) {
      const offset = new URL(url).searchParams.get('offset')!;
      offsets.push(offset);
      return Response.json({ total: 60, objectIDs: [Number(offset) + 1] });
    }
    const id = Number(url.split('/').pop());
    return Response.json(item(id, { primaryImage: id === 25 ? image : '' }));
  }));
  const limited = await met.searchAvailable('Monet', 0, true, 2);
  assert.deepEqual(offsets, ['0', '12']);
  assert.equal(limited.result.nextPage, 2);
  offsets.length = 0;
  const found = await met.searchAvailable('Monet');
  assert.deepEqual(offsets, ['0', '12', '24']);
  assert.equal(found.result.items[0].objectId, 25);
  assert.equal(found.result.nextPage, 3);
});

test('discovery does not hide request failures or scan beyond the last page', async () => {
  let searches = 0;
  const met = new MetClient(mock(url => {
    if (url.includes('/search?')) {
      searches++;
      return Response.json({ total: 60, objectIDs: [1] });
    }
    return new Response(null, { status: 503 });
  }));
  const result = await met.searchAvailable('Monet');
  assert.equal(searches, 1);
  assert.equal(result.result.failures.length, 1);
  const last = new MetClient(mock(url => url.includes('/search?') ? Response.json({ total: 1, objectIDs: [1] }) : Response.json(item(1, { primaryImage: '' }))));
  assert.equal((await last.searchAvailable('Monet')).pages.length, 1);
  await assert.rejects(last.searchAvailable('Monet', 0, true, 6), /Invalid page budget/);
});

import Fastify from 'fastify';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Library, LibraryError, MAX_BYTES, validateImage } from './library.ts';
import { ProviderError } from './provider-gateway.ts';
import { MetClient, MetError } from './met.ts';
import { CollectionError } from './collections.ts';
import { PreparationError, PRESETS, DEFAULT_RECIPE, TARGET_BYTES } from './preparation.ts';

const defaultDist = fileURLToPath(new URL('../dist/', import.meta.url));
export function createServer(library: Library, museum = new MetClient(fetch, library.provider.request), dist = defaultDist) {
  const app = Fastify({ bodyLimit: MAX_BYTES, logger: false });
  app.addHook('onRequest', async (req, reply) => {
    const host = req.headers.host ?? '';
    if (!/^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host)) return reply.code(403).send({ error: 'Loopback hosts only' });
    const origin = req.headers.origin;
    if (origin && origin !== 'http://' + host) return reply.code(403).send({ error: 'Cross-origin request rejected' });
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer')
      .header('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  });
  app.addContentTypeParser(['image/png', 'image/jpeg', 'application/octet-stream'], { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof LibraryError || error instanceof PreparationError || error instanceof CollectionError) return reply.code(400).send({ error: error.message });
    if (error instanceof ProviderError) return reply.code(400).send({ error: error.message });
    if (error instanceof MetError) return reply.code(502).send({ error: error.message });
    const candidate = typeof error === 'object' && error !== null && 'statusCode' in error ? error.statusCode : undefined;
    const status = typeof candidate === 'number' && candidate >= 400 && candidate < 500 ? candidate : 500;
    if (status === 500) console.error(error);
    return reply.code(status).send({ error: status === 500 ? 'Unexpected server error' : error instanceof Error ? error.message : 'Invalid request' });
  });
  app.get('/api/providers', async (_req,reply) => reply.header('Cache-Control','no-store').send({items:[library.provider.status()]}));
  app.put<{Body:unknown}>('/api/providers/met', {bodyLimit:4096}, async req=>library.provider.update(req.body));
  app.put<{Body:unknown}>('/api/providers/met/cache', {bodyLimit:1024}, async req=>library.provider.configureCache(req.body));
  app.delete('/api/providers/met/cache', async ()=>library.provider.clearCache());
  app.post('/api/providers/met/resume', async ()=>library.provider.resume());
  app.post('/api/providers/met/test', async ()=>{ library.provider.assertEnabled(); await museum.testConnection(); return library.provider.status(); });
  app.get('/api/artwork', async () => ({ items: library.list(), savedMetIds: library.metIds() }));
  app.get<{ Params: { id: string } }>('/api/artwork/:id/original', async (req, reply) => {
    const item = library.original(req.params.id);
    if (!item) return reply.code(404).send({ error: 'Artwork not found' });
    return reply.type(item.artwork.format === 'PNG' ? 'image/png' : 'image/jpeg').send(item.bytes);
  });
  app.get<{ Querystring: { q?: string; page?: string; scope?: string } }>('/api/discover', async (req, reply) => {
    const { q, page = '0', scope = 'paintings' } = req.query;
    if (typeof q !== 'string' || !q.trim() || q.length > 200 || !/^\d{1,3}$/.test(page) || Number(page) > 832 || !['all', 'paintings'].includes(scope)) {
      return reply.code(400).send({ error: 'Invalid search parameters' });
    }
    library.provider.assertEnabled();
    try { return await museum.searchAvailable(q, Number(page), scope === 'paintings', 3); }
    catch (error) { return reply.code(502).send({ error: error instanceof MetError ? error.message : 'Museum request failed' }); }
  });
  app.post<{ Params: { id: string } }>('/api/discover/:id/save', async (req, reply) => {
    const id = Number(req.params.id);
    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id < 1) return reply.code(400).send({ error: 'Invalid object ID' });
    const saved = library.savedMet(id);
    if (saved) return saved;
    library.provider.assertEnabled();
    let result;
    try { result = await museum.download(id); }
    catch (error) { return reply.code(502).send({ error: error instanceof MetError ? error.message : 'Museum download failed' }); }
    const { artwork, bytes } = result;
    return library.add(bytes, { title: artwork.title, artist: artwork.artist, license: artwork.license, source: 'met' }, artwork);
  });
  app.get<{ Params:{id:string} }>('/api/discover/:id/preview', async (req,reply)=>{
    const id=Number(req.params.id);
    if(!/^\d+$/.test(req.params.id)||!Number.isSafeInteger(id)||id<1)return reply.code(400).send({error:'Invalid object ID'});
    library.provider.assertEnabled();
    const bytes=await museum.preview(id);
    const info=await validateImage(bytes);
    return reply.header('Cache-Control','no-store').type(info.format==='PNG'?'image/png':'image/jpeg').send(bytes);
  });
  app.post<{ Querystring: { title?: string; artist?: string; source?: string; license?: string; decorative?: string }; Body: Buffer }>('/api/import', async (req, reply) => {
    const { title, artist = '', source = 'personal', license = '', decorative } = req.query;
    if (decorative !== 'yes' || !Buffer.isBuffer(req.body) || typeof title !== 'string' || typeof artist !== 'string' || typeof license !== 'string' || (source !== 'personal' && source !== 'generated')) {
      return reply.code(400).send({ error: 'Select a decorative image and complete its metadata' });
    }
    return library.add(req.body, { title, artist, source, license });
  });
  app.get('/api/collections', async () => ({ items: library.collections.list() }));
  app.post<{ Body: unknown }>('/api/collections', { bodyLimit: 8192 }, async req => library.collections.create(req.body));
  app.get<{ Params: { id: string } }>('/api/collections/:id', async req => library.collections.get(req.params.id));
  app.put<{ Params: { id: string }; Body: unknown }>('/api/collections/:id', { bodyLimit: 8192 }, async req => library.collections.update(req.params.id, req.body));
  app.delete<{ Params: { id: string } }>('/api/collections/:id', async req => library.collections.remove(req.params.id));
  app.post<{ Params: { id: string }; Body: unknown }>('/api/collections/:id/members', { bodyLimit: 700000 }, async req => library.collections.changeMembers(req.params.id, req.body));
  app.get<{ Params: { id: string } }>('/api/collections/:id/assets', async (req, reply) => reply.header('Cache-Control','no-store').send({ items: library.collectionAssets(req.params.id) }));
  app.get('/api/preparation/profiles', async () => ({ presets: PRESETS, defaults: DEFAULT_RECIPE, maxBytes: TARGET_BYTES }));
  app.get<{ Params: { id: string } }>('/api/artwork/:id/derivatives', async req => ({ items: library.derivatives(req.params.id) }));
  app.post<{ Params: { id: string }; Body: unknown }>('/api/artwork/:id/prepare/preview', { bodyLimit: 4096 }, async (req, reply) => {
    const preview = await library.preview(req.params.id, req.body);
    return reply.header('Cache-Control', 'no-store').header('X-Preparation-Metadata', JSON.stringify(preview.details)).type('image/jpeg').send(preview.bytes);
  });
  app.post<{ Params: { id: string }; Body: { recipe?: unknown; sha256?: string } }>('/api/artwork/:id/prepare', { bodyLimit: 4096 }, async req => library.prepare(req.params.id, req.body?.recipe, req.body?.sha256));
  app.delete<{ Params: { id: string } }>('/api/derivatives/:id', async req => library.deleteDraft(req.params.id));
  app.get<{ Params: { id: string } }>('/api/derivatives/:id/preview', async (req, reply) => {
    const result = library.preparedImage(req.params.id);
    if (!result) return reply.code(404).send({ error: 'Derivative not found' });
    return reply.header('Cache-Control', 'no-store').type('image/jpeg').send(result.bytes);
  });
  app.post<{ Params: { id: string }; Body: { approved?: boolean } }>('/api/derivatives/:id/approval', { bodyLimit: 1024 }, async (req, reply) => {
    if (typeof req.body?.approved !== 'boolean') return reply.code(400).send({ error: 'Approval must be explicit' });
    return library.approve(req.params.id, req.body.approved);
  });
  app.get<{ Params: { id: string } }>('/api/derivatives/:id/download', async (req, reply) => {
    const result = library.preparedImage(req.params.id);
    if (!result) return reply.code(404).send({ error: 'Derivative not found' });
    if (!result.item.approved) return reply.code(403).send({ error: 'Approve artwork before export' });
    return reply.header('Cache-Control', 'no-store').header('Content-Disposition', 'attachment; filename="artwork-' + result.item.id + '.jpg"').type('image/jpeg').send(result.bytes);
  });
  app.get('/', async (_req, reply) => {
    try { return reply.type('text/html; charset=utf-8').send(await readFile(join(dist, 'index.html'))); }
    catch { return reply.code(503).send({ error: 'Run npm run build before starting the application' }); }
  });
  app.get<{ Params: { file: string } }>('/assets/:file', async (req, reply) => {
    const file = req.params.file;
    if (!/^[a-zA-Z0-9_-]+\.(js|css)$/.test(file)) return reply.code(404).send();
    try { return reply.type(file.endsWith('.js') ? 'application/javascript' : 'text/css').send(await readFile(join(dist, 'assets', file))); }
    catch { return reply.code(404).send(); }
  });
  app.addHook('onClose', async () => library.close());
  return app;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const library = new Library(process.env.FRAME_ART_LIBRARY ?? fileURLToPath(new URL('../data-ts/', import.meta.url)));
  const server = createServer(library);
  try {
    await server.listen({ host: '127.0.0.1', port: Number(process.env.PORT ?? '8080') });
    console.log(server.listeningOrigin);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.close(); });
  } catch (error) { console.error(error); await server.close(); process.exitCode = 1; }
}

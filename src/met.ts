/** Public-domain museum discovery and download; no local writes. */
import type { ProviderTransport, RequestKind, RequestSpec } from './provider-gateway.ts';
const BASE = 'https://collectionapi.metmuseum.org/public/collection';
const PAGE_SIZE = 12;
const MAX_IMAGE = 20 * 1024 * 1024;
const MAX_JSON = 2 * 1024 * 1024;
export type Artwork = {
  objectId: number; title: string; artist: string; date: string;
  license: 'CC0'; sourceUrl: string; image: string; preview: string;
};

export type ExcludedArtwork = {
  objectId: number;
  title?: string;
  reason: 'not_found' | 'not_public_domain' | 'missing_primary_image' | 'unsupported_image_url';
};

type ObjectResult = { artwork: Artwork } | { excluded: ExcludedArtwork };

export class MetError extends Error {
  readonly status?: number;
  readonly retryAfter?: string;
  constructor(message: string, status?: number, retryAfter?: string) {
    super(message);
    this.name = 'MetError';
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function imageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.host === 'images.metmuseum.org' &&
      !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MetError('Invalid Met JSON response');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

async function readBounded(response: Response, max: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new MetError('Empty response');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get('content-length')) > max) throw new MetError('Response exceeds size limit');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw new MetError('Response exceeds size limit');
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class MetClient {
  private readonly request: typeof fetch;
  private readonly transport?: ProviderTransport;
  constructor(request: typeof fetch = fetch, transport?: ProviderTransport) { this.request = request; this.transport = transport; }

  private async get(url: string, accept: string, max: number, kind: RequestKind = 'metadata', fresh = false): Promise<Buffer> {
    const spec: RequestSpec = {url,kind,fresh};
    const send = async () => {
    const response = await this.request(url, {
      headers: { Accept: accept, 'User-Agent': 'FrameArtManager/0.3.0 (+https://github.com/Seroph386/frame-art-manager)' },
      redirect: 'error', signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new MetError(`Met HTTP ${response.status}`, response.status, response.headers.get('retry-after') ?? undefined);
    }
    const control=response.headers.get('cache-control') ?? '';
    const age=Number(response.headers.get('age') ?? 0);
    const maxAge=control.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)/i);
    if(/(?:^|,)\s*(?:no-store|no-cache|private)\b/i.test(control))spec.cacheMaxAgeMs=0;
    else if(maxAge)spec.cacheMaxAgeMs=Math.max(0,(Number(maxAge[1])-(Number.isFinite(age)?Math.max(age,0):0))*1000);
    return readBounded(response, max);
    };
    return this.transport ? this.transport(spec,send) : send();
  }

  private async json(url: string, fresh = false): Promise<Record<string, unknown>> {
    const data = await this.get(url, 'application/json', MAX_JSON, 'metadata', fresh);
    try { return record(JSON.parse(data.toString('utf8'))); }
    catch { throw new MetError('Invalid Met JSON response'); }
  }

  async inspectObject(id: number, fresh = false): Promise<ObjectResult> {
    if (!validId(id)) throw new MetError('Invalid object ID');
    let obj: Record<string, unknown>;
    try { obj = await this.json(`${BASE}/v1/objects/${id}`, fresh); }
    catch (err) {
      if (err instanceof MetError && err.status === 404) return { excluded: { objectId: id, reason: 'not_found' } };
      throw err;
    }
    if (obj.objectID !== id) throw new MetError('Object response ID does not match request');
    const title = text(obj.title, 'Untitled');
    const exclude = (reason: ExcludedArtwork['reason']): ObjectResult => ({ excluded: { objectId: id, title, reason } });
    if (obj.isPublicDomain !== true) return exclude('not_public_domain');
    if (typeof obj.primaryImage !== 'string' || !obj.primaryImage.trim()) return exclude('missing_primary_image');
    const image = imageUrl(obj.primaryImage);
    if (!image) return exclude('unsupported_image_url');
    return { artwork: { objectId: id, title, artist: text(obj.artistDisplayName, 'Unknown artist'),
      date: text(obj.objectDate), license: 'CC0', sourceUrl: `https://www.metmuseum.org/art/collection/search/${id}`,
      image, preview: imageUrl(obj.primaryImageSmall) ?? image } };
  }

  async object(id: number, fresh = false): Promise<Artwork | null> {
    const result = await this.inspectObject(id, fresh);
    return 'artwork' in result ? result.artwork : null;
  }

  async search(query: string, page = 0, paintings = true) {
    query = query.trim();
    if (!query || query.length > 200 || !Number.isInteger(page) || page < 0 || page > 832) {
      throw new MetError('Invalid search or page');
    }
    const url = `${BASE}/v1.1/search?q=${encodeURIComponent(query)}&hasImages=true${paintings ? '&departmentId=11' : ''}&offset=${page * PAGE_SIZE}&limit=${PAGE_SIZE}`;
    const result = await this.json(url);
    if (typeof result.total !== 'number' || !Number.isSafeInteger(result.total) || result.total < 0 ||
        (result.objectIDs !== null && !Array.isArray(result.objectIDs))) throw new MetError('Invalid search response');
    const ids = [...new Set((result.objectIDs as unknown[] | null ?? []).filter(validId))].slice(0, PAGE_SIZE);
    const items: Artwork[] = [];
    const failures: { objectId: number; message: string }[] = [];
    const excluded: ExcludedArtwork[] = [];
    // Limit metadata fan-out to two requests at a time.
    for (let i = 0; i < ids.length; i += 2) {
      const batch = ids.slice(i, i + 2);
      const results = await Promise.allSettled(batch.map(id => this.inspectObject(id)));
      for (const [index, entry] of results.entries()) {
        if (entry.status === 'fulfilled') {
          if ('artwork' in entry.value) items.push(entry.value.artwork);
          else excluded.push(entry.value.excluded);
        }
        else failures.push({ objectId: batch[index], message: String(entry.reason) });
      }
    }
    const nextPage = (page + 1) * PAGE_SIZE < Math.min(result.total, 9996) ? page + 1 : null;
    return { total: result.total, page, items, failures, excluded, inspected: ids.length, nextPage };
  }

  // Skip empty raw pages within a fixed request budget. Never skip a page with request failures.
  async searchAvailable(query: string, page = 0, paintings = true, maxPages = 3) {
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 5) throw new MetError('Invalid page budget');
    const pages = [];
    for (let i = 0; i < maxPages; i++) {
      const result = await this.search(query, page, paintings);
      pages.push(result);
      if (result.items.length || result.failures.length || result.nextPage === null) break;
      page = result.nextPage;
    }
    return { pages, result: pages[pages.length - 1] };
  }

  async testConnection(): Promise<void> {
    const result = await this.json(`${BASE}/v1.1/search?q=landscape&hasImages=true&offset=0&limit=1`, true);
    if (!Number.isSafeInteger(result.total) || typeof result.total !== 'number' || result.total < 0) throw new MetError('Invalid search response');
  }

  async preview(id: number): Promise<Buffer> {
    const artwork = await this.object(id);
    if (!artwork) throw new MetError('No verified public-domain image');
    return this.get(artwork.preview, 'image/*', MAX_IMAGE, 'preview');
  }

  async download(id: number): Promise<{ artwork: Artwork; bytes: Buffer }> {
    const artwork = await this.object(id, true);
    if (!artwork) throw new MetError('No verified public-domain image');
    const bytes = await this.get(artwork.image, 'image/*', MAX_IMAGE, 'download', true);
    // Full decoding and format validation belong to the image-processing layer.
    return { artwork, bytes };
  }
}

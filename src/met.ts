/** Public-domain museum discovery and download; no local writes. */
const BASE = 'https://collectionapi.metmuseum.org/public/collection';
const PAGE_SIZE = 12;
const MAX_IMAGE = 20 * 1024 * 1024;
const MAX_JSON = 2 * 1024 * 1024;
export type Artwork = {
  objectId: number; title: string; artist: string; date: string;
  license: 'CC0'; sourceUrl: string; image: string; preview: string;
};

export class MetError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'MetError';
    this.status = status;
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
  constructor(request: typeof fetch = fetch) { this.request = request; }

  private async get(url: string, accept: string, max: number): Promise<Buffer> {
    const response = await this.request(url, {
      headers: { Accept: accept, 'User-Agent': 'FrameArtManager/0.3.0 (+https://github.com/Seroph386/frame-art-manager)' },
      redirect: 'error', signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new MetError(`Met HTTP ${response.status}`, response.status);
    }
    return readBounded(response, max);
  }

  private async json(url: string): Promise<Record<string, unknown>> {
    const data = await this.get(url, 'application/json', MAX_JSON);
    try { return record(JSON.parse(data.toString('utf8'))); }
    catch { throw new MetError('Invalid Met JSON response'); }
  }

  async object(id: number): Promise<Artwork | null> {
    if (!validId(id)) throw new MetError('Invalid object ID');
    let obj: Record<string, unknown>;
    try { obj = await this.json(`${BASE}/v1/objects/${id}`); }
    catch (err) {
      if (err instanceof MetError && err.status === 404) return null;
      throw err;
    }
    const image = imageUrl(obj.primaryImage);
    if (obj.objectID !== id || obj.isPublicDomain !== true || !image) return null;
    return { objectId: id, title: text(obj.title, 'Untitled'), artist: text(obj.artistDisplayName, 'Unknown artist'),
      date: text(obj.objectDate), license: 'CC0', sourceUrl: `https://www.metmuseum.org/art/collection/search/${id}`,
      image, preview: imageUrl(obj.primaryImageSmall) ?? image };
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
    // Limit metadata fan-out to two requests at a time.
    for (let i = 0; i < ids.length; i += 2) {
      const batch = ids.slice(i, i + 2);
      const results = await Promise.allSettled(batch.map(id => this.object(id)));
      for (const [index, entry] of results.entries()) {
        if (entry.status === 'fulfilled') { if (entry.value) items.push(entry.value); }
        else failures.push({ objectId: batch[index], message: String(entry.reason) });
      }
    }
    return { total: result.total, page, items, failures };
  }

  async download(id: number): Promise<{ artwork: Artwork; bytes: Buffer }> {
    const artwork = await this.object(id);
    if (!artwork) throw new MetError('No verified public-domain image');
    const bytes = await this.get(artwork.image, 'image/*', MAX_IMAGE);
    // Full decoding and format validation belong to the image-processing layer.
    return { artwork, bytes };
  }
}

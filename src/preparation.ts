import sharp from 'sharp';

export class PreparationError extends Error {}
export type Recipe = { width: number; height: number; fit: 'cover' | 'contain'; x: number; y: number; matte: string; border: number; quality: number; grayscale: boolean };
export const PRESETS = [
  { id: 'landscape-4k', label: '4K landscape', width: 3840, height: 2160 },
  { id: 'landscape-hd', label: 'Full HD landscape', width: 1920, height: 1080 },
  { id: 'portrait-hd', label: 'Full HD portrait', width: 1080, height: 1920 },
  { id: 'digital-frame', label: 'Digital frame', width: 1280, height: 800 },
] as const;
export const DEFAULT_RECIPE: Recipe = { width: 3840, height: 2160, fit: 'contain', x: 50, y: 50, matte: '#e8e3d7', border: 0, quality: 92, grayscale: false };
export const TARGET_BYTES = 5 * 1024 * 1024;
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}
export function parseRecipe(input: unknown): Recipe {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PreparationError('Invalid preparation settings');
  const r = input as Record<string, unknown>;
  if (!integer(r.width, 64, 4096) || !integer(r.height, 64, 4096) || r.width * r.height > 16_777_216 ||
      (r.fit !== 'cover' && r.fit !== 'contain') || !integer(r.x, 0, 100) || !integer(r.y, 0, 100) ||
      typeof r.matte !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(r.matte) ||
      !integer(r.border, 0, Math.floor((Math.min(r.width, r.height) - 64) / 2)) ||
      !integer(r.quality, 60, 100) || typeof r.grayscale !== 'boolean') {
    throw new PreparationError('Invalid dimensions, placement, matte, border or quality');
  }
  return { width: r.width, height: r.height, fit: r.fit, x: r.x, y: r.y, matte: r.matte.toLowerCase(), border: r.border, quality: r.quality, grayscale: r.grayscale };
}

export type Geometry = { crop: { left: number; top: number; width: number; height: number }; imageWidth: number; imageHeight: number; left: number; top: number; right: number; bottom: number };
export function geometry(sourceWidth: number, sourceHeight: number, r: Recipe): Geometry {
  const w = r.width - 2*r.border, h = r.height - 2*r.border;
  let cw = sourceWidth, ch = sourceHeight, iw: number, ih: number;
  if (r.fit === 'cover') {
    if (sourceWidth / sourceHeight > w / h) cw = Math.max(1, Math.floor(sourceHeight * w / h));
    else ch = Math.max(1, Math.floor(sourceWidth * h / w));
    if (cw < w || ch < h) throw new PreparationError('Crop would require upscaling. Choose a smaller output or preserve composition.');
    iw = w; ih = h;
  } else {
    const scale = Math.min(1, w / sourceWidth, h / sourceHeight);
    iw = Math.max(1, Math.floor(sourceWidth * scale)); ih = Math.max(1, Math.floor(sourceHeight * scale));
  }
  const left = r.border + Math.round((w - iw) * r.x / 100);
  const top = r.border + Math.round((h - ih) * r.y / 100);
  return { crop: { left: Math.round((sourceWidth - cw) * r.x / 100), top: Math.round((sourceHeight - ch) * r.y / 100), width: cw, height: ch },
    imageWidth: iw, imageHeight: ih, left, top, right: r.width - iw - left, bottom: r.height - ih - top };
}

export async function prepareImage(bytes: Buffer, input: unknown) {
  const recipe = parseRecipe(input);
  if (bytes.length < 1 || bytes.length > 20 * 1024 * 1024) throw new PreparationError('Invalid source image size');
  const source = sharp(bytes, { limitInputPixels: 40_000_000, failOn: 'warning' });
  const meta = await source.metadata();
  if (!['jpeg', 'png'].includes(meta.format ?? '') || !meta.width || !meta.height || (meta.pages ?? 1) !== 1) throw new PreparationError('Unsupported source image');
  // Normalize EXIF orientation before measuring or cropping. No metadata is copied to the derivative.
  const { data, info } = await source.autoOrient().flatten({ background: recipe.matte }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new PreparationError('Unsupported source color space');
  const g = geometry(info.width, info.height, recipe);
  let pipeline = sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
    .extract(g.crop).resize(g.imageWidth, g.imageHeight, { fit: 'fill' });
  if (g.left || g.right || g.top || g.bottom) pipeline = pipeline.extend({ left: g.left, right: g.right, top: g.top, bottom: g.bottom, background: recipe.matte });
  // Render geometry once, then explicitly preserve three RGB channels for grayscale.
  const rendered = await pipeline.toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  if (rendered.info.width !== recipe.width || rendered.info.height !== recipe.height || rendered.info.channels !== 3) throw new PreparationError('Unexpected output geometry');
  if (recipe.grayscale) {
    for (let i = 0; i < rendered.data.length; i += 3) {
      const y = Math.round(0.2126 * rendered.data[i] + 0.7152 * rendered.data[i + 1] + 0.0722 * rendered.data[i + 2]);
      rendered.data[i] = rendered.data[i + 1] = rendered.data[i + 2] = y;
    }
  }
  for (let quality = recipe.quality; ; quality = Math.max(60, quality - 5)) {
    const output = await sharp(rendered.data, { raw: { width: recipe.width, height: recipe.height, channels: 3 } })
      .toColourspace('srgb').jpeg({ quality, progressive: false, chromaSubsampling: '4:2:0' }).toBuffer();
    if (output.length <= TARGET_BYTES) return { bytes: output, recipe, geometry: g, quality, sourceWidth: info.width, sourceHeight: info.height };
    if (quality === 60) throw new PreparationError('Output exceeds 5 MiB. Choose a smaller resolution.');
  }
}

export type Derivative = { id: string; artworkId: string; sha256: string; recipe: Recipe; quality: number; bytes: number; width: number; height: number; imageWidth: number; imageHeight: number; sourceWidth: number; sourceHeight: number; approved: boolean; createdAt: string; profileVersion: 1 };

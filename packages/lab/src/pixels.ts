import type { ParamDef } from '@takazudo/zudo-patterns-sdk';

// Shared with scripts/param-smoke.mjs, so this file must not import anything
// that only a bundler can resolve.

type Pixels = Uint8ClampedArray;

export interface ParamVariant {
  label: string;
  params: Record<string, number>;
}

/** The values that show whether a control works: both ends of a slider, every option otherwise. */
export function paramVariants(def: ParamDef): ParamVariant[] {
  switch (def.type) {
    case 'slider':
      return [
        { label: `min=${def.min}`, params: { [def.key]: def.min } },
        { label: `max=${def.max}`, params: { [def.key]: def.max } },
      ];
    case 'select':
      return def.options.map((option) => ({
        label: `${option.label}(${option.value})`,
        params: { [def.key]: option.value },
      }));
    case 'toggle':
      return [
        { label: 'off(0)', params: { [def.key]: 0 } },
        { label: 'on(1)', params: { [def.key]: 1 } },
      ];
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/** True when every pixel is the background colour. */
export function isBlank(pixels: Pixels, bgHex: string): boolean {
  const [r, g, b] = hexToRgb(bgHex);
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] !== r || pixels[i + 1] !== g || pixels[i + 2] !== b) return false;
  }
  return true;
}

export function pixelsEqual(a: Pixels, b: Pixels): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function isOpaque(pixels: Pixels): boolean {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) return false;
  return true;
}

/** Share of pixels (0 to 1) with a channel that differs by more than `tolerance`. */
export function differingShare(a: Pixels, b: Pixels, tolerance = 8): number {
  if (a.length !== b.length) return 1;
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const delta = Math.max(
      Math.abs(a[i] - b[i]),
      Math.abs(a[i + 1] - b[i + 1]),
      Math.abs(a[i + 2] - b[i + 2]),
    );
    if (delta > tolerance) changed++;
  }
  return changed / (a.length / 4);
}

/** Share of the image covered by its most common colour, with near-identical colours merged. */
export function dominantShare(pixels: Pixels): number {
  const counts = new Map<number, number>();
  let max = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const key = ((pixels[i] >> 4) << 8) | ((pixels[i + 1] >> 4) << 4) | (pixels[i + 2] >> 4);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > max) max = count;
  }
  return max / (pixels.length / 4);
}

export function relativeLuminance(r: number, g: number, b: number): number {
  const linear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export interface CalmResult {
  /** Share of the image (0 to 1) in the largest connected low-contrast region. */
  share: number;
  /** Contrast ratio of the better of white or black text over 95% of that region. */
  titleContrast: number;
}

/**
 * Measure the space left for a title. The image is averaged into small cells, so
 * fine grain does not count as detail. A block of cells is calm when its lightness
 * varies little, and only the largest connected group of calm blocks counts.
 */
export function measureCalmSpace(pixels: Pixels, width: number, height: number): CalmResult {
  const cell = Math.max(1, Math.round(Math.min(width, height) / 126));
  const cellsPerBlock = 6;
  const cols = Math.floor(width / cell);
  const rows = Math.floor(height / cell);
  const luminance = new Float64Array(cols * rows);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = cy * cell; y < (cy + 1) * cell; y++) {
        for (let x = cx * cell; x < (cx + 1) * cell; x++) {
          const i = (y * width + x) * 4;
          r += pixels[i];
          g += pixels[i + 1];
          b += pixels[i + 2];
        }
      }
      const area = cell * cell;
      luminance[cy * cols + cx] = relativeLuminance(r / area, g / area, b / area);
    }
  }

  const blockCols = Math.floor(cols / cellsPerBlock);
  const blockRows = Math.floor(rows / cellsPerBlock);
  const blockCells = (block: number) => {
    const values: number[] = [];
    const left = (block % blockCols) * cellsPerBlock;
    const top = Math.floor(block / blockCols) * cellsPerBlock;
    for (let y = top; y < top + cellsPerBlock; y++) {
      for (let x = left; x < left + cellsPerBlock; x++) values.push(luminance[y * cols + x]);
    }
    return values;
  };
  const total = blockCols * blockRows;
  const calm = Array.from({ length: total }, (_, block) => {
    const values = blockCells(block);
    return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05) <= 1.25;
  });

  let largest: number[] = [];
  const seen = new Set<number>();
  for (let start = 0; start < total; start++) {
    if (!calm[start] || seen.has(start)) continue;
    const region = [start];
    seen.add(start);
    for (let i = 0; i < region.length; i++) {
      const block = region[i];
      const x = block % blockCols;
      const neighbours = [
        x > 0 ? block - 1 : -1,
        x < blockCols - 1 ? block + 1 : -1,
        block - blockCols,
        block + blockCols,
      ];
      for (const next of neighbours) {
        if (next < 0 || next >= total || !calm[next] || seen.has(next)) continue;
        seen.add(next);
        region.push(next);
      }
    }
    if (region.length > largest.length) largest = region;
  }
  if (largest.length === 0) return { share: 0, titleContrast: 1 };

  const values = largest.flatMap(blockCells).sort((a, b) => a - b);
  const dark = values[Math.floor(values.length * 0.05)];
  const light = values[Math.ceil(values.length * 0.95) - 1];
  return {
    share: largest.length / total,
    titleContrast: Math.max(1.05 / (light + 0.05), (dark + 0.05) / 0.05),
  };
}

/** A pixel with less difference between its channels counts as grey. */
const MIN_CHROMA = 20;

/** Share of pixels with a clear hue outside `hue`, or with any clear hue when it is null. */
export function foreignShare(
  pixels: Pixels,
  hue: readonly [from: number, to: number] | null,
): { share: number; example: string } {
  let foreign = 0;
  let strongest = 0;
  let example = '';
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    if (chroma < MIN_CHROMA) continue;
    if (hue) {
      const sector = max === r ? (g - b) / chroma + 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
      const degrees = (sector * 60) % 360;
      if (degrees >= hue[0] && degrees <= hue[1]) continue;
    }
    foreign++;
    if (chroma > strongest) {
      strongest = chroma;
      example = `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
    }
  }
  return { share: foreign / (pixels.length / 4), example };
}

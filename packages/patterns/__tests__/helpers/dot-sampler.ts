/**
 * Dot-sampler helper for aspect-invariance tests.
 *
 * Two public interfaces:
 *
 * 1. `sampleDotsAtGrid` — direct measurement at known grid positions.
 *    Use this for `pulsing-dot-grid` where the grid layout is deterministic
 *    and the UV-normalisation bug produces large (>50 %) deformations.
 *    Each cell centre is sampled, and the dot FWHM in x and y is measured via
 *    the blurred signal relative to each cell's own peak (immune to variation
 *    in dot brightness across the grid).
 *
 * 2. `sampleDots` — local-maxima detection over the blurred signal.
 *    Use this for `ctx.arc()` patterns (halftone, stipple, phyllotaxis) where
 *    grid positions are not known in advance.  Returns the median aspect ratio
 *    over all detected features; the median suppresses the ~10 % pixel-
 *    discretisation noise that affects individual small-dot measurements.
 *
 * Note on tolerances:
 *   - `sampleDotsAtGrid` is accurate to ±1 px per half-extent.  For
 *     pulsing-dot-grid's default dot radius of ~11 px (800×800 canvas), that
 *     is ~5 % relative error — just inside the 5 % acceptance band.  The bug
 *     under test produces aspect ratios of ~1.9 on 1200×630, so there is ample
 *     headroom.
 *   - `sampleDots` returns the median over ≥4 measurements.  For 10 px-wide
 *     dots the median converges to within ~3 % of the true value.
 */

// ---------------------------------------------------------------------------
// Internal utilities
// ---------------------------------------------------------------------------

/** Build a 1-D Gaussian kernel of length (2r+1), normalised to sum=1. */
function gaussian1d(radius: number): Float32Array {
  const size = 2 * radius + 1;
  const sigma = radius / 2.0;
  const k = new Float32Array(size);
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const d = i - radius;
    k[i] = Math.exp(-(d * d) / (2 * sigma * sigma));
    sum += k[i];
  }
  for (let i = 0; i < size; i++) k[i] /= sum;
  return k;
}

const BLUR_RADIUS = 3;
const KERNEL_1D = gaussian1d(BLUR_RADIUS);

/**
 * Convert RGBA pixel data to a single-channel float image in [0, 1].
 * Signal = |pixel_luma - bg_luma| / 255.
 */
function toSignalMap(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  bgR: number,
  bgG: number,
  bgB: number,
): Float32Array {
  const bgLuma = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
  const signal = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      signal[y * width + x] = Math.abs(luma - bgLuma) / 255;
    }
  }
  return signal;
}

/** Separable Gaussian blur (two 1-D passes). */
function blur(src: Float32Array, width: number, height: number): Float32Array {
  const k = KERNEL_1D;
  const r = BLUR_RADIUS;
  const tmp = new Float32Array(width * height);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = 0;
      for (let d = -r; d <= r; d++) {
        const sx = Math.min(Math.max(x + d, 0), width - 1);
        v += src[y * width + sx] * k[d + r];
      }
      tmp[y * width + x] = v;
    }
  }
  const dst = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = 0;
      for (let d = -r; d <= r; d++) {
        const sy = Math.min(Math.max(y + d, 0), height - 1);
        v += tmp[sy * width + x] * k[d + r];
      }
      dst[y * width + x] = v;
    }
  }
  return dst;
}

/**
 * Measure the FWHM half-extent from a centre pixel in one direction.
 * Scans outward until signal < peak/2 or maxExtent is reached.
 */
function halfExtentFwhm(
  blurred: Float32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  peak: number,
  dx: number,
  dy: number,
  maxExtent: number,
): number {
  const half = peak * 0.5;
  let d = 0;
  while (d < maxExtent) {
    const nx = cx + (d + 1) * dx;
    const ny = cy + (d + 1) * dy;
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) break;
    if (blurred[ny * width + nx] < half) break;
    d++;
  }
  return d;
}

// ---------------------------------------------------------------------------
// Public interface 1: sampleDotsAtGrid
// ---------------------------------------------------------------------------

/** One grid-based measurement result. */
export interface GridDotMeasurement {
  /** Grid cell column index. */
  cellX: number;
  /** Grid cell row index. */
  cellY: number;
  /** Centre pixel X. */
  cx: number;
  /** Centre pixel Y. */
  cy: number;
  /** FWHM width in pixels. */
  width: number;
  /** FWHM height in pixels. */
  height: number;
  /** width / height. */
  aspectRatio: number;
}

export interface SampleDotsAtGridOptions {
  /** Background colour components (0–255). */
  bgR: number;
  bgG: number;
  bgB: number;
  /** Grid density (number of cells per side). */
  gridDensity: number;
  /**
   * How many grid cells to skip at each edge to avoid partial dots.
   * Default: 1.
   */
  edgeCells?: number;
  /** Maximum FWHM scan distance in pixels. Default: 80. */
  maxExtent?: number;
}

/**
 * Directly sample dots at known grid-cell-centre positions.
 *
 * Reliable for patterns whose cell layout is determined by the canvas
 * dimensions and a known `gridDensity`.  Returns one measurement per cell
 * (excluding border cells as configured by `edgeCells`).
 */
export function sampleDotsAtGrid(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: SampleDotsAtGridOptions,
): GridDotMeasurement[] {
  const { bgR, bgG, bgB, gridDensity, edgeCells = 1, maxExtent = 80 } = options;

  const signal = toSignalMap(data, width, height, bgR, bgG, bgB);
  const blurred = blur(signal, width, height);

  const results: GridDotMeasurement[] = [];

  const cols = Math.floor(gridDensity);
  const rows = Math.floor(gridDensity);

  for (let cellY = edgeCells; cellY < rows - edgeCells; cellY++) {
    for (let cellX = edgeCells; cellX < cols - edgeCells; cellX++) {
      const cx = Math.round((cellX + 0.5) * width / gridDensity);
      const cy = Math.round((cellY + 0.5) * height / gridDensity);

      if (cx < 0 || cx >= width || cy < 0 || cy >= height) continue;

      const peak = blurred[cy * width + cx];
      if (peak < 0.01) continue;

      const right = halfExtentFwhm(blurred, width, height, cx, cy, peak, 1, 0, maxExtent);
      const left  = halfExtentFwhm(blurred, width, height, cx, cy, peak, -1, 0, maxExtent);
      const down  = halfExtentFwhm(blurred, width, height, cx, cy, peak, 0, 1, maxExtent);
      const up    = halfExtentFwhm(blurred, width, height, cx, cy, peak, 0, -1, maxExtent);

      const measW = left + right + 1;
      const measH = up + down + 1;

      if (measW < 2 || measH < 2) continue;

      results.push({
        cellX,
        cellY,
        cx,
        cy,
        width: measW,
        height: measH,
        aspectRatio: measW / measH,
      });
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// Public interface 2: sampleDots (generic blob detection)
// ---------------------------------------------------------------------------

/** One generic-sampler result. */
export interface DotMeasurement {
  cx: number;
  cy: number;
  width: number;
  height: number;
  aspectRatio: number;
}

export interface SampleDotsOptions {
  bgR: number;
  bgG: number;
  bgB: number;
  /** Threshold fraction of global max for local-maxima detection. Default: 0.4. */
  thresholdFraction?: number;
  /** Minimum pixel separation between centres. Default: 12. */
  minSeparation?: number;
  /** Edge margin in pixels. Default: 15. */
  edgeMargin?: number;
  /** Maximum FWHM scan distance. Default: 40. */
  maxExtent?: number;
  /** Maximum number of dots to return. Default: 40. */
  maxDots?: number;
  /**
   * Minimum measured FWHM (in pixels) in either direction to accept a sample.
   * Dots smaller than this are too few pixels wide for accurate aspect-ratio
   * measurement and are silently dropped.  Default: 0 (accept all sizes).
   */
  minFwhm?: number;
}

/**
 * Generic local-maxima detection and aspect measurement.
 * Returns individual measurements; the caller should compute the median
 * aspect ratio for noise robustness on small dots.
 */
export function sampleDots(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: SampleDotsOptions,
): DotMeasurement[] {
  const {
    bgR, bgG, bgB,
    thresholdFraction = 0.40,
    minSeparation = 12,
    edgeMargin = 15,
    maxExtent = 40,
    maxDots = 40,
    minFwhm = 0,
  } = options;

  const signal = toSignalMap(data, width, height, bgR, bgG, bgB);
  const blurred = blur(signal, width, height);

  let maxVal = 0;
  for (let i = 0; i < blurred.length; i++) {
    if (blurred[i] > maxVal) maxVal = blurred[i];
  }
  if (maxVal < 0.01) return [];

  const threshold = maxVal * thresholdFraction;

  // Find local maxima
  const raw: Array<{ x: number; y: number; v: number }> = [];
  for (let y = edgeMargin; y < height - edgeMargin; y++) {
    for (let x = edgeMargin; x < width - edgeMargin; x++) {
      const v = blurred[y * width + x];
      if (v < threshold) continue;
      let isMax = true;
      for (let dy = -1; dy <= 1 && isMax; dy++) {
        for (let dx = -1; dx <= 1 && isMax; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (blurred[(y + dy) * width + (x + dx)] >= v) isMax = false;
        }
      }
      if (isMax) raw.push({ x, y, v });
    }
  }

  raw.sort((a, b) => b.v - a.v);
  const sep2 = minSeparation * minSeparation;
  const kept: typeof raw = [];
  for (const m of raw) {
    if (!kept.some((k) => (m.x - k.x) ** 2 + (m.y - k.y) ** 2 < sep2)) kept.push(m);
  }

  const results: DotMeasurement[] = [];
  for (const { x, y } of kept) {
    if (results.length >= maxDots) break;
    const peak = blurred[y * width + x];
    if (peak <= 0) continue;

    const right = halfExtentFwhm(blurred, width, height, x, y, peak, 1, 0, maxExtent);
    const left  = halfExtentFwhm(blurred, width, height, x, y, peak, -1, 0, maxExtent);
    const down  = halfExtentFwhm(blurred, width, height, x, y, peak, 0, 1, maxExtent);
    const up    = halfExtentFwhm(blurred, width, height, x, y, peak, 0, -1, maxExtent);

    const measW = left + right + 1;
    const measH = up + down + 1;
    if (measW < 3 || measH < 3) continue;
    if (measW < minFwhm || measH < minFwhm) continue;

    results.push({ cx: x, cy: y, width: measW, height: measH, aspectRatio: measW / measH });
  }

  return results;
}

/** Compute the median of an array of numbers. Returns NaN for empty arrays. */
export function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

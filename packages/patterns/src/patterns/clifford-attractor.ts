import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor, shuffleArray, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'intensity',
    label: 'Intensity',
    type: 'slider',
    min: 0.3,
    max: 2.5,
    step: 0.1,
    defaultValue: 1.2,
  },
  {
    key: 'bands',
    label: 'Color Bands',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
    // pgen#2190 flow-a (judgment call): integer COUNT of discrete color bands the
    // density histogram is quantized into. The key 'bands' has no
    // STRUCTURAL_KEY_SUBSTRINGS needle (heuristic → 'stepped'), but changing it
    // re-buckets the entire density→palette mapping, so pin 'structural' to get
    // the coarse treatment and avoid color-band aliasing under modulation.
    modulationProfile: 'structural',
  },
  granularityParam({ label: 'Scale' }),
  // Clifford attractor coefficients — the four scalars fully determine the
  // attractor's shape. rng-scalar: drawn once per seed, now exposed as sliders.
  // rand() is still consumed unconditionally in the same order to preserve byte-
  // stability for existing seeds when a and b use 2 draws each (sign + magnitude).
  {
    key: 'coeffA',
    label: 'Coeff A',
    type: 'slider',
    min: -2.0,
    max: 2.0,
    step: 0.05,
    defaultValue: 1.5,
    advanced: true,
  },
  {
    key: 'coeffB',
    label: 'Coeff B',
    type: 'slider',
    min: -2.0,
    max: 2.0,
    step: 0.05,
    defaultValue: -1.8,
    advanced: true,
  },
  {
    key: 'coeffC',
    label: 'Coeff C',
    type: 'slider',
    min: -1.6,
    max: 1.6,
    step: 0.05,
    defaultValue: 1.6,
    advanced: true,
  },
  {
    key: 'coeffD',
    label: 'Coeff D',
    type: 'slider',
    min: -1.6,
    max: 1.6,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
  // Iteration density multiplier — width*height*N controls cloud density/quality.
  // hardcoded-const: was fixed at 12; exposed to let users trade quality for speed.
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
    advanced: true,
  },
];

/**
 * Clifford attractor: iterate the Clifford map
 *   x' = sin(a*y) + c*cos(a*x)
 *   y' = sin(b*x) + d*cos(b*y)
 * into a density histogram, then tone-map density to palette bands.
 * The pre-pass iteration count is bound to canvas AREA so the 64×64 sweep
 * stays fast.
 */
// scheme-mode: semantic — bg base; fg pool quantized by point density
export const cliffordAttractor: PatternGenerator = {
  name: 'clifford-attractor',
  displayName: 'Clifford Attractor',
  description: 'Delicate swirling filaments traced by a chaotic mathematical orbit, with color deepening where the threads crowd together — an ethereal, smoke-like web of curves',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const intensity = getParam(options, paramDefs, 'intensity');
    const bandCount = Math.max(2, Math.round(getParam(options, paramDefs, 'bands')));
    // Granularity = camera scale (former global zoom). >1 zooms into the centre.
    const scale = getParam(options, paramDefs, 'granularity');

    // Clifford coefficients — now exposed as sliders (seedRandomize: true).
    // randomizeDefaults() has already consumed rand() draws for each coefficient
    // slider (coeffA, B, C, D) and stored them in options.params. Read back via
    // getParam. The original sign-biased draws for a/b are replaced by the
    // slider range [-2, 2] which covers the same useful territory.
    const a = getParam(options, paramDefs, 'coeffA');
    const b = getParam(options, paramDefs, 'coeffB');
    const c = getParam(options, paramDefs, 'coeffC');
    const d = getParam(options, paramDefs, 'coeffD');

    // Density histogram buffer.
    const density = new Float32Array(width * height);

    // Pre-pass iteration count: width*height*density (hardcoded-const now exposed).
    const densityMult = getParam(options, paramDefs, 'density');
    const iterations = Math.floor(width * height * densityMult);

    // Orbit start point (negligible visual effect after burn-in). Consume rand()
    // unconditionally so the stream position is stable for any future additions.
    const x0 = rand() * 0.2 - 0.1;
    const y0 = rand() * 0.2 - 0.1;

    // Pass 1 — measure the orbit's actual extent (auto-fit) so the cloud fills
    // the frame regardless of seed, instead of trusting a hardcoded range.
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    {
      let x = x0, y = y0;
      for (let i = 0; i < iterations; i++) {
        const nx = Math.sin(a * y) + c * Math.cos(a * x);
        const ny = Math.sin(b * x) + d * Math.cos(b * y);
        x = nx;
        y = ny;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }

    // Centre + half-span from the measured extent; min-span guard prevents a
    // collapsed orbit dividing by ~0. granularity scales the half-span (camera
    // zoom on the fitted cloud) — fitting is independent of granularity so the
    // control stays live.
    const cxData = (minX + maxX) / 2;
    const cyData = (minY + maxY) / 2;
    const spanX = Math.max(maxX - minX, 1e-3);
    const spanY = Math.max(maxY - minY, 1e-3);
    const halfX = (spanX / 2) / scale;
    const halfY = (spanY / 2) / scale;

    // Pass 2 — bin the same orbit (same coeffs + start, zero rand()) into the
    // density buffer using the fitted, centred, granularity-scaled mapping.
    {
      let x = x0, y = y0;
      for (let i = 0; i < iterations; i++) {
        const nx = Math.sin(a * y) + c * Math.cos(a * x);
        const ny = Math.sin(b * x) + d * Math.cos(b * y);
        x = nx;
        y = ny;
        const px = Math.floor(((x - cxData + halfX) / (2 * halfX)) * width);
        const py = Math.floor(((y - cyData + halfY) / (2 * halfY)) * height);
        if (px >= 0 && px < width && py >= 0 && py < height) {
          density[py * width + px] += 1;
        }
      }
    }

    // Find peak density for normalization.
    let maxD = 0;
    for (let i = 0; i < density.length; i++) {
      if (density[i] > maxD) maxD = density[i];
    }
    if (maxD <= 0) maxD = 1;

    const img = ctx.getImageData(0, 0, width, height);
    const data = img.data;

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Pre-resolve band colors as a gradient through the shuffled fg pool.
    const bandColors: [number, number, number][] = [];
    for (let bIdx = 0; bIdx < bandCount; bIdx++) {
      const t = bandCount === 1 ? 0 : bIdx / (bandCount - 1);
      const idx = Math.min(palette.length - 1, Math.floor(t * palette.length));
      const next = Math.min(palette.length - 1, idx + 1);
      const localT = t * palette.length - idx;
      const hex = lerpColor(palette[idx], palette[next], Math.max(0, Math.min(1, localT)));
      bandColors.push(hexToRgb(hex));
    }

    for (let p = 0; p < density.length; p++) {
      const dRaw = density[p];
      if (dRaw <= 0) continue;
      // Log tone-map for visual balance, scaled by intensity.
      const norm = Math.min(1, (Math.log1p(dRaw) / Math.log1p(maxD)) * intensity);
      const band = Math.min(bandCount - 1, Math.floor(norm * bandCount));
      const [r, g, bl] = bandColors[band];
      const off = p * 4;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = bl;
      data[off + 3] = 255;
    }

    ctx.putImageData(img, 0, 0);

    // Consume one extra rand() draw unconditionally to keep stream stable
    // regardless of palette branch taken above.
    shuffleArray(palette, rand);
  },
};

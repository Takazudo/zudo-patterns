import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'feed', label: 'Feed Rate', type: 'slider', min: 0.02, max: 0.06, step: 0.002, defaultValue: 0.037 },
  { key: 'kill', label: 'Kill Rate', type: 'slider', min: 0.055, max: 0.07, step: 0.001, defaultValue: 0.06 },
  { key: 'steps', label: 'Reaction Steps', type: 'slider', min: 20, max: 200, step: 10, defaultValue: 90 },
  { key: 'bands', label: 'Tone Bands', type: 'slider', min: 2, max: 6, step: 1, defaultValue: 4 },
  granularityParam(),
];

/**
 * Reaction-Diffusion Blobs — a Gray-Scott reaction-diffusion system run on a coarse
 * grid (bounded iterations) seeded by noise, producing organic coral / fingerprint
 * blob structures, then upscaled and tone-banded across the palette.
 */
// scheme-mode: indexed — bg + concentration bands from the fg pool
export const reactionDiffusionBlobs: PatternGenerator = {
  name: 'reaction-diffusion-blobs',
  displayName: 'Reaction-Diffusion Blobs',
  description: 'Gray-Scott coral/blob structures from a bounded RD simulation',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const feed = getParam(options, paramDefs, 'feed');
    const kill = getParam(options, paramDefs, 'kill');
    const steps = getParam(options, paramDefs, 'steps');
    const bands = getParam(options, paramDefs, 'bands');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Coarse simulation grid — cells scale inversely with granularity, capped so the
    // total RD work stays well within width*height regardless of canvas size.
    const baseGrid = 80;
    const gw = Math.max(16, Math.min(120, Math.round(baseGrid / granularity)));
    const gh = Math.max(16, Math.min(120, Math.round((baseGrid * height) / width / granularity)));

    const noise = createNoise2D(rand);
    const nox = rand() * 1000;
    const noy = rand() * 1000;

    const n = gw * gh;
    let a = new Float32Array(n);
    let b = new Float32Array(n);
    let a2 = new Float32Array(n);
    let b2 = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      a[i] = 1;
      const gx = i % gw;
      const gy = (i / gw) | 0;
      // Noise-seeded pockets of chemical B kick off the reaction.
      const seed = fbm(noise, (gx / gw) * 6 + nox, (gy / gh) * 6 + noy, 3);
      b[i] = seed > 0.35 ? 0.6 : 0;
    }

    const dA = 1.0;
    const dB = 0.5;
    const idx = (x: number, y: number): number =>
      ((y + gh) % gh) * gw + ((x + gw) % gw);

    for (let s = 0; s < steps; s++) {
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
          const i = y * gw + x;
          const av = a[i];
          const bv = b[i];
          // 3x3 Laplacian (toroidal) — canonical Gray-Scott kernel weights
          // (orthogonal 0.2, diagonal 0.05, center -1) keep the explicit Euler
          // integration numerically stable. Oversized weights diverge to NaN.
          const lapA =
            0.2 * (a[idx(x - 1, y)] + a[idx(x + 1, y)] + a[idx(x, y - 1)] + a[idx(x, y + 1)]) +
            0.05 * (a[idx(x - 1, y - 1)] + a[idx(x + 1, y - 1)] + a[idx(x - 1, y + 1)] + a[idx(x + 1, y + 1)]) -
            av;
          const lapB =
            0.2 * (b[idx(x - 1, y)] + b[idx(x + 1, y)] + b[idx(x, y - 1)] + b[idx(x, y + 1)]) +
            0.05 * (b[idx(x - 1, y - 1)] + b[idx(x + 1, y - 1)] + b[idx(x - 1, y + 1)] + b[idx(x + 1, y + 1)]) -
            bv;
          const abb = av * bv * bv;
          a2[i] = av + (dA * lapA - abb + feed * (1 - av));
          b2[i] = bv + (dB * lapB + abb - (kill + feed) * bv);
        }
      }
      let t = a; a = a2; a2 = t;
      t = b; b = b2; b2 = t;
    }

    // Build a per-cell display field, range-normalized so the tone bands span
    // the actual concentration spread regardless of how far the reaction ran.
    // If the field collapses to a near-constant (RD homogenized for this seed),
    // fall back to the noise seed so the canvas never renders flat.
    const disp = new Float32Array(n);
    let bMin = Infinity;
    let bMax = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = Number.isFinite(b[i]) ? b[i] : 0;
      disp[i] = v;
      if (v < bMin) bMin = v;
      if (v > bMax) bMax = v;
    }
    const range = bMax - bMin;
    if (range > 1e-6) {
      for (let i = 0; i < n; i++) disp[i] = (disp[i] - bMin) / range;
    } else {
      for (let i = 0; i < n; i++) {
        const gx = i % gw;
        const gy = (i / gw) | 0;
        disp[i] = fbm(noise, (gx / gw) * 6 + nox, (gy / gh) * 6 + noy, 3) * 0.5 + 0.5;
      }
    }

    const rgbs = fgColors.map((c) => hexToRgb(c));
    const img = ctx.createImageData(width, height);
    const data = img.data;
    for (let y = 0; y < height; y++) {
      const gy = Math.min(gh - 1, (y * gh / height) | 0);
      let p = y * width * 4;
      for (let x = 0; x < width; x++) {
        const gx = Math.min(gw - 1, (x * gw / width) | 0);
        const v = disp[gy * gw + gx];
        const band = Math.min(bands - 1, Math.max(0, Math.floor(v * bands)));
        const [r, g, bl] = rgbs[band % rgbs.length];
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = bl;
        data[p + 3] = 255;
        p += 4;
      }
    }
    ctx.putImageData(img, 0, 0);
  },
};

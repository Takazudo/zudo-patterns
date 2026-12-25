import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depthBands',
    label: 'Depth Bands',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'shelfSoftness',
    label: 'Shelf Softness',
    min: 0.1,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  granularityParam({ label: 'Seafloor Scale' }),
];

/**
 * bathymetric-rise — a seafloor depth field rendered as stacked bathymetric
 * tint bands (shallow→deep), where the sea level slides upward through the
 * range so each depth band rises into the next shade like a tide flooding in.
 *
 * Motion: a sea-level offset advances by one whole band over the 4s loop and
 * wraps, so the rising bands return exactly to their start and
 * frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — depth maps to a bathymetric tint stepping through fgColors
export const bathymetricRise: PatternGenerator = {
  name: 'bathymetric-rise',
  displayName: 'Bathymetric Rise',
  description: 'Ocean-depth tint bands over a seafloor field where the sea level slides upward, making each bathymetric shade rise into the next like a flooding tide',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 2, composite_4_p75_ms: 4 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const depthBands = Math.round(getParam(options, paramDefs, 'depthBands'));
    const shelfSoftness = getParam(options, paramDefs, 'shelfSoftness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;

    // Sea level rises by exactly one band over the loop, then wraps.
    const phase = loopPhase(options.timeSec, 4, 1);
    const rise = phase / (2 * Math.PI);

    const baseScale = 0.01;
    const noiseScale = baseScale * granularity;
    const cx = width / 2;
    const cy = height / 2;
    const step = Math.max(2, Math.round(4 / granularity));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const depth =
          (fbm(
            noise,
            (x - cx + ox) * noiseScale + cx * baseScale,
            (y - cy + oy) * noiseScale + cy * baseScale,
            4,
          ) +
            1) /
          2;
        // Quantize into depth bands; the rising sea level shifts the band index.
        const scaled = depth * depthBands + rise;
        const band = Math.floor(scaled);
        const raw = scaled - band;
        // shelfSoftness controls how much the within-band gradient blends shades.
        const frac = Math.min(1, raw / shelfSoftness);
        const c0 = palette[((band % palette.length) + palette.length) % palette.length];
        const c1 = palette[(((band + 1) % palette.length) + palette.length) % palette.length];
        ctx.fillStyle = lerpColor(c0, c1, frac);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};

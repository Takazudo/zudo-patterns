import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'seedCount',
    label: 'Cell Count',
    min: 8,
    max: 26,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'ringFreq',
    label: 'Ring Frequency',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * ripple-bloom-cells — a Voronoi mosaic recoloured by a concentric ripple that
 * blooms outward from the canvas centre. Each cell's colour is chosen by its
 * distance from centre fed through a moving radial sine, so rings of colour
 * expand through the cells like a drop landing in a sheet of tissue.
 *
 * Motion: ripple coordinate = distance·freq − phase; phase loops a whole number
 * of cycles per 4s, so rings emitted at t=0 return at t=4s (seamless). Cell
 * geometry is fixed (rand only).
 */
// scheme-mode: gradient — cells crossfade across fgColors driven by an expanding radial ripple
export const rippleBloomCells: PatternGenerator = {
  name: 'ripple-bloom-cells',
  displayName: 'Ripple Bloom Cells',
  description: 'A Voronoi mosaic recoloured by concentric rings of colour blooming outward from the centre, so palette bands expand through the cells like a drop spreading across tissue',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternColors(options);

    const { width, height, rand } = options;
    const seedCount = Math.round(getParam(options, paramDefs, 'seedCount'));
    const ringFreq = getParam(options, paramDefs, 'ringFreq');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg, bg];
    const stops = palette.length;

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;

    type Seed = { x: number; y: number; color: [number, number, number] };
    const seeds: Seed[] = [];
    for (let i = 0; i < seedCount; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const dist = Math.hypot(x - cx, y - cy) / maxR;
      // Expanding ripple coordinate → continuous palette position.
      const w = 0.5 + 0.5 * Math.sin(dist * ringFreq * Math.PI * 2 - phase);
      const t = w * stops;
      const lo = Math.floor(t) % stops;
      const hi = (lo + 1) % stops;
      const frac = t - Math.floor(t);
      seeds.push({ x, y, color: hexToRgb(lerpColor(palette[lo], palette[hi], frac)) });
    }

    // Granularity scales sampling coarseness: higher granularity = finer step.
    const step = Math.max(1, Math.round(3 / granularity));
    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        let best = Infinity;
        let bi = 0;
        for (let s = 0; s < seeds.length; s++) {
          const dx = x - seeds[s].x;
          const dy = y - seeds[s].y;
          const d = dx * dx + dy * dy;
          if (d < best) {
            best = d;
            bi = s;
          }
        }
        const [r, g, b] = seeds[bi].color;
        for (let yy = y; yy < Math.min(y + step, height); yy++) {
          for (let xx = x; xx < Math.min(x + step, width); xx++) {
            const idx = (yy * width + xx) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  },
};

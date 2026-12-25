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
    defaultValue: 15,
  },
  {
    type: 'slider',
    key: 'flowAngle',
    label: 'Flow Angle',
    min: 0,
    max: 360,
    step: 15,
    defaultValue: 45,
  },
  granularityParam(),
];

/**
 * cell-color-flow — a fixed Voronoi cell mosaic with a colour wave that flows
 * across it along a chosen direction. Each cell continuously crossfades between
 * adjacent palette colours, and the crossfade position advances with both the
 * cell's projection onto the flow axis and time — so colour appears to pour
 * across the cells like dye moving through a tissue.
 *
 * Motion: per-cell palette coordinate u = projection + phase; phase loops a
 * whole number of cycles per 4s (seamless). Cell geometry is fixed (rand only).
 */
// scheme-mode: gradient — cells crossfade between adjacent fgColors as the wave passes
export const cellColorFlow: PatternGenerator = {
  name: 'cell-color-flow',
  displayName: 'Cell Color Flow',
  description: 'A Voronoi cell mosaic with colour pouring across it along a flow axis, each cell crossfading between adjacent palette hues as the wave of colour sweeps through the tissue',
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
    const flowAngle = getParam(options, paramDefs, 'flowAngle');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg, bg];
    const stops = palette.length;

    const ang = (flowAngle * Math.PI) / 180;
    const fx = Math.cos(ang);
    const fy = Math.sin(ang);
    const diag = Math.abs(fx) * width + Math.abs(fy) * height || 1;

    type Seed = { x: number; y: number; u: number; color: [number, number, number] };
    const seeds: Seed[] = [];
    for (let i = 0; i < seedCount; i++) {
      const x = rand() * width;
      const y = rand() * height;
      // Projection of the cell centre onto the flow axis, normalised to [0,1).
      const proj = (x * fx + y * fy) / diag;
      const t = proj * stops + phase / (Math.PI * 2) * stops;
      const lo = ((Math.floor(t) % stops) + stops) % stops;
      const hi = (lo + 1) % stops;
      const frac = t - Math.floor(t);
      seeds.push({
        x,
        y,
        u: t,
        color: hexToRgb(lerpColor(palette[lo], palette[hi], frac)),
      });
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

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'seedCount',
    label: 'Seed Count',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'driftAmount',
    label: 'Drift Amount',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * voronoi-drift — a Voronoi cell mosaic whose seed points drift along small
 * closed orbits, so cell boundaries continuously re-shape as nearest-seed
 * ownership shifts. Each seed has a fixed phase offset so the whole field
 * churns rather than translating as one block.
 *
 * Motion: every seed orbits a tiny circle once per 4s loop, so t=0 and t=4s
 * place every seed back at its start (seamless). rand only sets the fixed
 * orbit centres/phases (structural); the orbit angle is time-driven.
 */
// scheme-mode: indexed — each cell takes a fgColor by its seed index
export const voronoiDrift: PatternGenerator = {
  name: 'voronoi-drift',
  displayName: 'Voronoi Drift',
  description: 'A Voronoi mosaic whose seed points wander along small orbits, so cell borders endlessly re-form as nearest-seed ownership shifts between neighbours',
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
    const driftAmount = getParam(options, paramDefs, 'driftAmount');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const minDim = Math.min(width, height);
    const orbit = driftAmount * minDim * 0.25;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Fixed structural seed layout (rand only) — motion is the orbit angle.
    type Seed = { x0: number; y0: number; ph: number; color: [number, number, number] };
    const seeds: Seed[] = [];
    for (let i = 0; i < seedCount; i++) {
      seeds.push({
        x0: rand() * width,
        y0: rand() * height,
        ph: rand() * Math.PI * 2,
        color: hexToRgb(palette[i % palette.length]),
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
          const sx = seeds[s].x0 + Math.cos(phase + seeds[s].ph) * orbit;
          const sy = seeds[s].y0 + Math.sin(phase + seeds[s].ph) * orbit;
          const dx = x - sx;
          const dy = y - sy;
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

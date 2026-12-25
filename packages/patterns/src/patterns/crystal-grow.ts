import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'seedCount',
    label: 'Nucleus Count',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'rimDepth',
    label: 'Rim Depth',
    min: 0.2,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * crystal-grow — a Voronoi cell field rendered as growing crystals. Each cell
 * is shaded by distance from its own nucleus, and that shading rim pulses
 * outward so each crystal looks like it is repeatedly nucleating and growing to
 * fill its cell. Nuclei have staggered phases, so crystals grow out of sync.
 *
 * Motion: per-pixel shade = smoothstep of (cellDist·k − phase − nucleusPhase),
 * a growth front sweeping from each nucleus. phase loops a whole number of
 * cycles per 4s (seamless). Cell geometry is fixed (rand only).
 */
// scheme-mode: indexed — each crystal cell takes a fgColor, shaded by its growth front
export const crystalGrow: PatternGenerator = {
  name: 'crystal-grow',
  displayName: 'Crystal Grow',
  description: 'A Voronoi field shaded as growing crystals, each cell darkening from its nucleus outward as a pulsing growth front sweeps to the cell wall, the crystals nucleating out of sync',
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
    const rimDepth = getParam(options, paramDefs, 'rimDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    type Seed = { x: number; y: number; ph: number; color: [number, number, number] };
    const seeds: Seed[] = [];
    for (let i = 0; i < seedCount; i++) {
      seeds.push({
        x: rand() * width,
        y: rand() * height,
        ph: rand() * Math.PI * 2,
        color: hexToRgb(palette[i % palette.length]),
      });
    }

    // Granularity scales sampling coarseness: higher granularity = finer step.
    const step = Math.max(1, Math.round(3 / granularity));
    const minDim = Math.min(width, height);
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
        const seed = seeds[bi];
        const dist = Math.sqrt(best) / (minDim * 0.5);
        // Growth front: a band of brightness sweeping outward from the nucleus.
        const front = 0.5 + 0.5 * Math.sin(dist * Math.PI * 4 - phase - seed.ph);
        const shade = 1 - rimDepth * (1 - front);
        const [cr, cg, cb] = seed.color;
        const r = Math.max(0, Math.min(255, cr * shade));
        const g = Math.max(0, Math.min(255, cg * shade));
        const b = Math.max(0, Math.min(255, cb * shade));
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

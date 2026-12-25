import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lobes',
    label: 'Vine Lobes',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'cycleCount',
    label: 'Color Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * arabesque-color-cycle — a fixed arabesque vine-scroll lattice whose tile colors
 * march through the palette in a diagonal wave, so hues flow across the static
 * geometry like a slowly recoloring tapestry.
 *
 * Motion: each tile's palette index is shifted by phase plus its diagonal rank,
 * so the recolor wave travels and the palette returns to its t=0 mapping at t=4s.
 */
// scheme-mode: indexed — tile hue = palette[(rank + phase) % n], blended
export const arabesqueColorCycle: PatternGenerator = {
  name: 'arabesque-color-cycle',
  displayName: 'Arabesque Color Cycle',
  description: 'A motionless arabesque vine lattice whose tile colors march diagonally through the palette in a recoloring wave, like a tapestry shifting hue',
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
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const lobes = Math.round(getParam(options, paramDefs, 'lobes'));
    const cycleCount = Math.round(getParam(options, paramDefs, 'cycleCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, cycleCount);
    const shift = (phase / (Math.PI * 2)) * (fgColors.length || 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const n = palette.length;

    const cell = Math.max(14, (Math.min(width, height) / 5) / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < cols; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        const rank = gx + gy;
        const u = rank + shift;
        const lo = ((Math.floor(u) % n) + n) % n;
        const frac = u - Math.floor(u);
        ctx.fillStyle = lerpColor(palette[lo], palette[(lo + 1) % n], frac);

        // arabesque vine petal: a rounded lobed rosette
        const r = cell * 0.46;
        ctx.beginPath();
        for (let s = 0; s <= 48; s++) {
          const a = (s / 48) * Math.PI * 2;
          const rad = r * (0.6 + 0.4 * Math.abs(Math.cos(a * lobes)));
          const x = cx + Math.cos(a) * rad;
          const y = cy + Math.sin(a) * rad;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'checkerSplit',
    label: 'Checker Split',
    min: 0,
    max: 100,
    step: 10,
    defaultValue: 50,
  },
  {
    type: 'slider',
    key: 'cycleTurns',
    label: 'Cycle Turns',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * tessellation-hue-cycle — a square tiling split into two interleaved checker
 * sub-lattices that march through the palette in opposite directions, so the
 * whole grid pulses through the color scheme like a chasing-lights marquee.
 *
 * Motion: each sub-lattice's palette index advances continuously with loopPhase
 * (one lattice +, the other −), interpolating between adjacent palette stops.
 * Every tile keeps its exact position and size — distinct from the spatial color
 * wave (this is a uniform global hue march, not a traveling front).
 */
// scheme-mode: indexed — two checker lattices index opposite ends of the palette
export const tessellationHueCycle: PatternGenerator = {
  name: 'tessellation-hue-cycle',
  displayName: 'Tessellation Hue Cycle',
  description: 'A square checker tiling whose two interleaved sub-lattices march through the palette in opposite directions, pulsing the whole grid through the color scheme',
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
    const checkerSplit = getParam(options, paramDefs, 'checkerSplit') / 100;
    const cycleTurns = Math.round(getParam(options, paramDefs, 'cycleTurns'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the square cell.
    const cell = Math.max(8, Math.round(28 * granularity));
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const phase = loopPhase(options.timeSec, 4, cycleTurns);
    const march = phase / (2 * Math.PI); // 0..1 per turn

    const sampleColor = (offset: number): string => {
      const u = ((offset % 1) + 1) % 1;
      const scaled = u * palette.length;
      const lo = Math.floor(scaled) % palette.length;
      const hi = (lo + 1) % palette.length;
      return lerpColor(palette[lo], palette[hi], scaled - Math.floor(scaled));
    };

    const inner = cell * (1 - 0.4 * (1 - checkerSplit));

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const even = (col + row) % 2 === 0;
        const offset = even ? march : -march + 0.5;
        ctx.fillStyle = sampleColor(offset);
        const pad = (cell - inner) / 2;
        ctx.fillRect(col * cell + pad, row * cell + pad, inner, inner);
      }
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'arcRings',
    label: 'Arc Rings',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'swellCycles',
    label: 'Swell Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * seigaiha-flow — overlapping concentric seigaiha (青海波) fan-arcs whose radii
 * breathe in a traveling swell, so each row of wave-scales rises and falls like
 * a tide instead of sitting still.
 *
 * Motion: a sinusoidal swell sweeps left-to-right across the rows over the 4s
 * loop (integer swellCycles), modulating each fan's drawn radius; frame at t=0
 * equals the frame at t=4s.
 */
// scheme-mode: indexed — concentric arcs of each fan cycle through fgColors outward
export const seigaihaFlow: PatternGenerator = {
  name: 'seigaiha-flow',
  displayName: 'Seigaiha Flow',
  description: 'Concentric blue-ocean-wave fan-arcs whose scale-rows swell and recede in a traveling tide, animating the classic seigaiha motif',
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
    const arcRings = Math.round(getParam(options, paramDefs, 'arcRings'));
    const swellCycles = Math.round(getParam(options, paramDefs, 'swellCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, swellCycles);

    // Granularity scales fan size: higher granularity = smaller, denser fans.
    const baseUnit = Math.max(10, Math.min(width, height) / (4 * granularity));
    const cols = Math.ceil(width / baseUnit) + 4;
    const rows = Math.ceil(height / (baseUnit * 0.6)) + 4;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    for (let r = 0; r < rows; r++) {
      const rowOffset = r % 2 === 0 ? 0 : baseUnit / 2;
      const cy = r * baseUnit * 0.6;
      for (let c = 0; c < cols; c++) {
        const cx = c * baseUnit + rowOffset;
        // Traveling swell: each fan's column position shifts when in the wave.
        const swell = 0.5 + 0.5 * Math.sin(phase - (cx / width) * Math.PI * 2);
        const maxR = baseUnit * (0.75 + 0.35 * swell);
        for (let ring = arcRings - 1; ring >= 0; ring--) {
          const rad = (maxR * (ring + 1)) / arcRings;
          ctx.fillStyle = palette[ring % palette.length];
          ctx.beginPath();
          ctx.arc(cx, cy, rad, Math.PI, Math.PI * 2);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};

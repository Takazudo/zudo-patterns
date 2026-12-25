import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bladeCount',
    label: 'Blades per Tile',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * rotating-tile-pinwheel — a square grid where every cell holds a multi-blade
 * pinwheel rosette; all rosettes spin in place about their own centers, with
 * neighbouring tiles counter-rotating to read as meshing gears.
 *
 * Motion: each tile's blade fan is rotated by loopPhase (sign flipped on a
 * checkerboard parity), an integer number of turns over the loop. Tile centers
 * never move — distinct from the global conic spin and from traveling waves.
 */
// scheme-mode: indexed — each tile's blades cycle through fgColors
export const rotatingTilePinwheel: PatternGenerator = {
  name: 'rotating-tile-pinwheel',
  displayName: 'Rotating Tile Pinwheel',
  description: 'A square grid of multi-blade pinwheel rosettes that spin in place, with neighbouring tiles counter-rotating like meshing gears',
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
    const bladeCount = Math.round(getParam(options, paramDefs, 'bladeCount'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales tile size: higher granularity = larger tiles.
    const tile = Math.max(12, Math.round(40 * granularity));
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const blade = (2 * Math.PI) / bladeCount;
    const radius = tile * 0.62;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + tile / 2;
        const cy = row * tile + tile / 2;
        const parity = (col + row) % 2 === 0 ? 1 : -1;
        const base = phase * parity;
        for (let b = 0; b < bladeCount; b++) {
          ctx.fillStyle = palette[(((col + row + b) % palette.length) + palette.length) % palette.length];
          const a0 = base + b * blade;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + radius * Math.cos(a0), cy + radius * Math.sin(a0));
          ctx.lineTo(
            cx + radius * Math.cos(a0 + blade * 0.5),
            cy + radius * Math.sin(a0 + blade * 0.5),
          );
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};

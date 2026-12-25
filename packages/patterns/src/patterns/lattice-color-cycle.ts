import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Color Band Width',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * lattice-color-cycle — a solid grid of filled square cells whose colors march
 * diagonally through the foreground palette: each cell continuously crossfades
 * to its neighbour's hue, so a wave of color sweeps across the lattice from
 * corner to corner like a rolling marquee.
 *
 * Motion: each cell's palette coordinate = diagonalIndex/band − phase·N; phase
 * advances integer palette-cycles over 4s so colors realign at t=4s (seamless).
 */
// scheme-mode: indexed — cells crossfade between adjacent fgColors entries
export const latticeColorCycle: PatternGenerator = {
  name: 'lattice-color-cycle',
  displayName: 'Lattice Color Cycle',
  description: 'A solid grid of filled cells whose colors crossfade through the palette in a diagonal wave, a band of hue rolling corner-to-corner across the lattice like a marquee',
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
    const bandWidth = Math.round(getParam(options, paramDefs, 'bandWidth'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const plen = palette.length;

    const cell = Math.max(8, 22 / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, 1);
    const shift = (phase / (Math.PI * 2)) * plen;

    for (let c = -2; c < cols; c++) {
      for (let r = -2; r < rows; r++) {
        // Diagonal palette coordinate that scrolls with time.
        const u = (c + r) / bandWidth - shift;
        const fu = ((u % plen) + plen) % plen;
        const lo = Math.floor(fu);
        const frac = fu - lo;
        const color = lerpColor(palette[lo % plen], palette[(lo + 1) % plen], frac);
        ctx.fillStyle = color;
        ctx.fillRect(c * cell + ox, r * cell + oy, cell + 0.5, cell + 0.5);
      }
    }
  },
};

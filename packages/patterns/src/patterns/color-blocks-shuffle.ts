import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'divisions',
    label: 'Grid Divisions',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * color-blocks-shuffle — a De-Stijl / Mondrian-style grid of flat color blocks
 * where each cell continuously cross-fades to the next palette colour on a
 * per-cell phase offset, so the whole composition keeps re-shuffling its colour
 * assignment like a slow kinetic colour-field.
 *
 * Motion: each cell's palette index advances continuously; the fractional part
 * cross-fades adjacent palette colours, and the advance completes a whole number
 * of palette rotations over the 4s loop (loopPhase, cycles=1) for seamlessness.
 * The grid structure and per-cell offsets are fixed by `rand` (structural).
 */
// scheme-mode: indexed — each block cross-fades around the fgColors ring
export const colorBlocksShuffle: PatternGenerator = {
  name: 'color-blocks-shuffle',
  displayName: 'Color Blocks Shuffle',
  description: 'A Mondrian-style grid of flat color blocks that continuously cross-fade through the palette on per-cell offsets, re-shuffling the color field',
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
    const rand = options.rand;

    const { width, height } = options;
    const baseDiv = Math.round(getParam(options, paramDefs, 'divisions'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the number of blocks per axis.
    const div = Math.max(2, Math.round(baseDiv * granularity));
    const cw = width / div;
    const ch = height / div;

    const palette = fgColors.length > 0 ? fgColors : [bg, bg];
    const n = palette.length;
    // Whole-ring advance over the loop keeps the colour cycle seamless.
    const advance = (loopPhase(options.timeSec, 4, 1) / (Math.PI * 2)) * n;

    for (let r = 0; r < div + 4; r++) {
      for (let c = 0; c < div + 4; c++) {
        const startIdx = Math.floor(rand() * n);
        const speed = 0.5 + rand();
        const u = startIdx + advance * speed;
        const lo = ((Math.floor(u) % n) + n) % n;
        const hi = (lo + 1) % n;
        const frac = u - Math.floor(u);
        ctx.fillStyle = lerpColor(palette[lo], palette[hi], frac);
        ctx.fillRect(c * cw, r * ch, cw + 1, ch + 1);
      }
    }
  },
};

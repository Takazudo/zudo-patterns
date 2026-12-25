import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileHeight',
    label: 'Tile Height',
    min: 6,
    max: 18,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'shiftCycles',
    label: 'Shift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * subway-shift-marquee — a wall of offset subway tiles where every other course
 * slides horizontally in opposite directions, so the rows of brick-shaped tiles
 * drift past each other like a two-way marquee, returning to their start each loop.
 *
 * Motion: a horizontal offset = loopPhase mapped to exactly one tile-width of
 * travel per cycle; even courses shift right, odd courses left. One-tile travel
 * makes the wrap seamless because tiles are periodic at the tile width.
 */
// scheme-mode: indexed — courses keep palette colors and counter-slide horizontally
export const subwayShiftMarquee: PatternGenerator = {
  name: 'subway-shift-marquee',
  displayName: 'Subway Shift Marquee',
  description: 'Offset subway tiles where alternating courses glide in opposite directions like a two-way marquee, sliding exactly one tile-width per loop',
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
    const tileHeight = getParam(options, paramDefs, 'tileHeight');
    const shiftCycles = Math.round(getParam(options, paramDefs, 'shiftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const th = Math.max(4, Math.round(tileHeight / granularity));
    const tw = th * 3; // subway tiles are long
    const grout = Math.max(1, Math.round(th * 0.16));

    const phase = loopPhase(options.timeSec, 4, shiftCycles);
    // One full tile-width of travel per cycle keeps the wrap seamless.
    const travel = (phase / (2 * Math.PI)) * tw;

    const rows = Math.ceil(height / th) + 4;
    const cols = Math.ceil(width / tw) + 6;
    for (let r = -2; r < rows; r++) {
      const y = r * th;
      const dir = r % 2 === 0 ? 1 : -1;
      const baseOffset = r % 2 === 0 ? 0 : tw / 2;
      const shift = dir * travel + baseOffset;
      for (let c = -3; c < cols; c++) {
        const x = c * tw + shift;
        ctx.fillStyle = palette[((r * 11 + c) % palette.length + palette.length) % palette.length];
        ctx.fillRect(x, y, tw - grout, th - grout);
      }
    }
  },
};

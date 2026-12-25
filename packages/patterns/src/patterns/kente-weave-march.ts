import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'strips',
    label: 'Loom Strips',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * kente-weave-march — horizontal kente loom strips made of alternating warp
 * blocks that scroll sideways, so the woven bands appear to march off the loom.
 *
 * Motion: each strip translates by a whole multiple of its block width across
 * the 4s loop, so the block grid at t=0 lands exactly on the grid at t=4s
 * (seamless). Even/odd strips march in opposite directions for an interlace feel.
 */
// scheme-mode: indexed — successive warp blocks step through fgColors
export const kenteWeaveMarch: PatternGenerator = {
  name: 'kente-weave-march',
  displayName: 'Kente Weave March',
  description: 'Horizontal kente loom strips of warp blocks that scroll sideways in alternating directions, the woven bands marching steadily off the loom edge',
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
    const strips = Math.round(getParam(options, paramDefs, 'strips'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const stripH = height / strips;
    // Granularity sets how many warp blocks tile one strip width.
    const blocksPerRow = Math.max(3, Math.floor(8 * granularity));
    const blockW = width / blocksPerRow;

    // One full march = blocksPerRow * blockW = width; integer-cycle for seamless loop.
    const phase = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);

    for (let s = 0; s < strips + 4; s++) {
      if (s >= strips) break;
      const dir = s % 2 === 0 ? 1 : -1;
      const shift = dir * phase * width;
      // Over-scan one block each side so the moving strip never bares the bg.
      for (let b = -2; b < blocksPerRow + 2; b++) {
        const x = (((b * blockW + shift) % width) + width) % width - blockW;
        const idx = (((b + s * 3) % palette.length) + palette.length) % palette.length;
        ctx.fillStyle = palette[idx];
        ctx.fillRect(x, s * stripH, blockW + 1, stripH + 1);
        // Thin contrasting weft thread crossing the block.
        ctx.fillStyle = palette[(idx + 3) % palette.length];
        ctx.fillRect(x + blockW * 0.4, s * stripH, blockW * 0.2, stripH + 1);
      }
    }
  },
};

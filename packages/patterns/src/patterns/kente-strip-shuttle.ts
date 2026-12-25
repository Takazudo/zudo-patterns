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
 * kente-strip-shuttle — vertical kente loom strips whose warp blocks slide back
 * and forth like a weaver's shuttle passing through the warp, the colour blocks
 * easing left then right rather than marching continuously off the edge.
 *
 * Motion: a cosine shuttle `cos(phase)` swings the block offset between two
 * extremes over the 4s loop (out-and-back), so the weave at t=0 returns to the
 * same position at t=4s (seamless). Adjacent strips shuttle in anti-phase so the
 * interlace flexes as the shuttle crosses.
 */
// scheme-mode: indexed — successive warp blocks step through fgColors
export const kenteStripShuttle: PatternGenerator = {
  name: 'kente-strip-shuttle',
  displayName: 'Kente Strip Shuttle',
  description: 'Vertical kente loom strips whose warp colour blocks ease back and forth like a weaver shuttle passing through the warp, adjacent strips flexing in opposite directions',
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
    const stripW = width / strips;
    // Granularity sets how many warp blocks stack down one strip.
    const blocksPerCol = Math.max(3, Math.floor(8 * granularity));
    const blockH = height / blocksPerCol;

    const base = loopPhase(options.timeSec, 4, 1);
    // Cosine shuttle: out-and-back swing. Quarter-cycle offset so t=0 lands
    // mid-swing. (The swing alone is half-loop symmetric, so the weave is also
    // carried by a vertical wrap-scroll below — that breaks the t=0 vs t=2 tie.)
    const swing = Math.cos(base + Math.PI / 2) * stripW * 0.35;
    // Vertical scroll fraction in [0,1): the warp blocks travel one block down
    // per loop, so t=0 != t=2 and t=0 == t=4 (seamless).
    const scroll = (base / (2 * Math.PI)) * blockH;

    for (let s = 0; s < strips + 4; s++) {
      if (s >= strips) break;
      const dir = s % 2 === 0 ? 1 : -1;
      const xBase = s * stripW + dir * swing;
      for (let b = -2; b < blocksPerCol + 2; b++) {
        // Wrap the block row downward so a block leaving the bottom re-enters top.
        const y = (((b * blockH + scroll) % height) + height) % height - blockH;
        const idx = (((b + s * 3) % palette.length) + palette.length) % palette.length;
        ctx.fillStyle = palette[idx];
        ctx.fillRect(xBase, y, stripW + 1, blockH + 1);
        // Thin weft thread crossing the warp block horizontally.
        ctx.fillStyle = palette[(idx + 3) % palette.length];
        ctx.fillRect(xBase, y + blockH * 0.4, stripW + 1, blockH * 0.2);
      }
    }
  },
};

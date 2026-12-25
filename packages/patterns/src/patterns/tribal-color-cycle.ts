import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Chevron Bands',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * tribal-color-cycle — stacked tribal chevron bands whose colours rotate
 * through the palette in lockstep, so the whole stack appears to flow colour
 * downward like a continuously re-dyed strip cloth.
 *
 * Motion: the palette index applied to each band advances by a whole palette
 * length across the loop (cycles=1), so the colouring at t=0 equals that at
 * t=4s (seamless). The chevron geometry itself stays fixed; only colour cycles.
 */
// scheme-mode: indexed — bands read fgColors at a time-advancing offset
export const tribalColorCycle: PatternGenerator = {
  name: 'tribal-color-cycle',
  displayName: 'Tribal Color Cycle',
  description: 'Stacked tribal chevron bands whose fills rotate through the palette in lockstep, colour flowing steadily down the strip like a cloth being re-dyed before your eyes',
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
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const bandH = height / bands;
    // Granularity sets the number of chevron zig-zags spanning the width.
    const teeth = Math.max(2, Math.floor(4 * granularity));
    const toothW = width / teeth;

    // Advance the colour index by exactly palette.length over the loop.
    const phase = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);
    const colorShift = phase * palette.length;

    for (let b = 0; b < bands + 4; b++) {
      if (b >= bands) break;
      const idx = Math.floor(b + colorShift) % palette.length;
      ctx.fillStyle = palette[idx];
      const y = b * bandH;
      const peak = b % 2 === 0 ? bandH * 0.5 : 0;
      ctx.beginPath();
      ctx.moveTo(-toothW, y + bandH);
      for (let t = -1; t <= teeth + 1; t++) {
        ctx.lineTo(t * toothW + toothW * 0.5, y + peak);
        ctx.lineTo((t + 1) * toothW, y + bandH);
      }
      ctx.lineTo(width + toothW, y + bandH + bandH);
      ctx.lineTo(-toothW, y + bandH + bandH);
      ctx.closePath();
      ctx.fill();
    }
  },
};

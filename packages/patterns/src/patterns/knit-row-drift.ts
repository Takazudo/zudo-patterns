import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Knit Rows',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * knit-row-drift — horizontal Fair-Isle / Scandinavian knit rows of alternating
 * V-stitch motifs that drift sideways, with adjacent rows sliding opposite ways
 * so the colourwork bands appear to scroll past one another like a moving loom.
 *
 * Motion: each row's horizontal offset advances with the drift phase, opposite
 * rows in counter-phase. Integer driftCycles over 4s wrap the offset exactly
 * one stitch-period, so the drift loops seamlessly.
 */
// scheme-mode: indexed — each row band picks its own fgColor for its stitches
export const knitRowDrift: PatternGenerator = {
  name: 'knit-row-drift',
  displayName: 'Knit Row Drift',
  description: 'Horizontal Fair-Isle knit rows of V-stitch motifs that drift sideways in opposite directions, scrolling past one another like a moving loom',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = height / Math.max(1, rows * granularity);
    const stitchW = rowH * 0.9;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // One full drift cycle slides exactly one stitch period for seamless wrap.
    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const rowCount = Math.ceil(height / rowH) + 4;
    const stPerRow = Math.ceil(width / stitchW) + 4;

    ctx.lineCap = 'round';
    for (let r = -2; r < rowCount; r++) {
      const y = r * rowH + rowH / 2;
      const dir = r % 2 === 0 ? 1 : -1;
      const drift = (dir * phase * stitchW) / (Math.PI * 2);
      const color = palette[((r % palette.length) + palette.length) % palette.length];
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, rowH * 0.14);
      for (let s = -2; s < stPerRow; s++) {
        const baseX = s * stitchW + drift;
        const x = ((baseX % (width + stitchW * 4)) + width + stitchW * 4) % (width + stitchW * 4) - stitchW * 2;
        // V-stitch chevron — the canonical Fair-Isle knit unit.
        ctx.beginPath();
        ctx.moveTo(x, y - rowH * 0.3);
        ctx.lineTo(x + stitchW * 0.5, y + rowH * 0.3);
        ctx.lineTo(x + stitchW, y - rowH * 0.3);
        ctx.stroke();
      }
    }
  },
};

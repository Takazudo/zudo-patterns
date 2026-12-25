import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Plait Columns',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'slideCycles',
    label: 'Slide Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * plait-column-slide — vertical columns of three-strand plait; adjacent columns
 * scroll their woven pattern upward and downward in alternation, so the whole
 * field reads like a row of plaits sliding past one another.
 *
 * Motion: each column's vertical offset advances by an integer number of plait
 * repeats over the 4s loop, so the woven pattern wraps seamlessly. A quarter-
 * phase offset keeps the still frame mid-slide.
 */
// scheme-mode: indexed — each plait column takes a distinct fgColors entry
export const plaitColumnSlide: PatternGenerator = {
  name: 'plait-column-slide',
  displayName: 'Plait Column Slide',
  description: 'A row of vertical three-strand plaits where neighbouring columns continuously slide their woven texture in opposite directions',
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
    const columns = Math.round(getParam(options, paramDefs, 'columns'));
    const slideCycles = Math.round(getParam(options, paramDefs, 'slideCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Quarter-cycle offset so the still frame is mid-slide.
    const phase = loopPhase(options.timeSec, 4, slideCycles) + Math.PI * 0.5;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const colW = width / columns;
    const segs = Math.max(8, Math.floor(12 * granularity));
    const segH = height / segs;
    const amp = colW * 0.3;

    ctx.lineCap = 'round';
    ctx.lineWidth = colW * 0.26;

    for (let c = 0; c < columns; c++) {
      const xMid = (c + 0.5) * colW;
      const dir = c % 2 === 0 ? 1 : -1;
      const base = palette[c % palette.length];
      // Slide offset: fraction of a segment, advancing over the loop.
      const slide = ((dir * phase) / (Math.PI * 2)) * height;

      // Two interleaved strands form the plait braid in this column.
      for (let strand = 0; strand < 2; strand++) {
        ctx.strokeStyle = lerpColor(base, '#ffffff', strand === 0 ? 0.0 : 0.3);
        ctx.beginPath();
        for (let i = 0; i <= segs + 2; i++) {
          const yRaw = i * segH - ((slide % segH) + segH) % segH;
          const wave = Math.sin((i / segs) * Math.PI * 2 * 3 + strand * Math.PI + (dir * phase));
          const x = xMid + wave * amp;
          if (i === 0) ctx.moveTo(x, yRaw);
          else ctx.lineTo(x, yRaw);
        }
        ctx.stroke();
      }
    }
  },
};

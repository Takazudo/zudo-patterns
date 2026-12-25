import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Plait Columns',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'scrollCycles',
    label: 'Scroll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * sliding-plait-columns — vertical three-strand plaits that scroll downward, the
 * whole braided rope appearing to feed continuously through each column.
 *
 * Motion: the braid's vertical crossing phase translates downward by an integer
 * number of repeat-units over the 4s loop, so it tiles back onto itself (seamless).
 */
// scheme-mode: indexed — the three strands of each plait take rotating fgColors
export const slidingPlaitColumns: PatternGenerator = {
  name: 'sliding-plait-columns',
  displayName: 'Sliding Plait Columns',
  description: 'Vertical three-strand plaits that scroll downward, each braided rope appearing to feed endlessly through its own column',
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
    const scrollCycles = Math.round(getParam(options, paramDefs, 'scrollCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, scrollCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const colW = width / columns;
    const strandW = colW * 0.22;
    // Granularity sets the vertical sampling density of the braid path.
    const steps = Math.max(40, Math.floor(80 * granularity)) + 4;
    const repeats = 4 * scrollCycles;
    // Scroll offset in the braid's parametric coordinate.
    const yOff = (phase / (2 * Math.PI)) * (height / repeats) * scrollCycles;

    ctx.lineWidth = strandW;
    ctx.lineCap = 'round';

    for (let col = 0; col < columns + 4; col++) {
      if (col >= columns) break;
      const cx = (col + 0.5) * colW;
      for (let strand = 0; strand < 3; strand++) {
        const color = palette[(col * 3 + strand) % palette.length];
        ctx.strokeStyle = lerpColor(color, '#ffffff', 0.1);
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const y = (i / steps) * height;
          const a = ((y + yOff) / height) * Math.PI * 2 * repeats + (strand * (Math.PI * 2)) / 3;
          const x = cx + Math.sin(a) * colW * 0.28;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  },
};

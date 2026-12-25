import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Scallop Columns',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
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
 * scallop-march — rows of overlapping fish-scale scallops that scroll steadily
 * upward, each row marching into the one above it, like a fabric of scales
 * being drawn past the frame.
 *
 * Motion: the vertical row offset advances by `phase` mapped to an integer
 * number of full row-heights over the 4s loop, so the scale field scrolls
 * seamlessly. rand only assigns each scale its structural colour.
 */
// scheme-mode: indexed — scallop rows cycle through fgColors as they scroll
export const scallopMarch: PatternGenerator = {
  name: 'scallop-march',
  displayName: 'Scallop March',
  description: 'Overlapping fish-scale scallops that scroll steadily upward row by row, like a fabric of scales drawn past the frame',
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

    // Granularity scales how many scallop columns fit (finer scales when high).
    const cols = Math.max(2, Math.round(columns * granularity));
    const cell = width / cols;
    const radius = cell * 0.62;
    const rowStep = cell * 0.66;
    const rows = Math.ceil(height / rowStep) + 4;

    const phase = loopPhase(options.timeSec, 4, scrollCycles);
    // Map phase (0..2π·cycles) to an integer number of row-heights scrolled.
    const scroll = (phase / (Math.PI * 2)) * rowStep;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    for (let r = 0; r < rows; r++) {
      const offsetX = r % 2 === 0 ? 0 : cell / 2;
      const yBase = height + rowStep * 2 - r * rowStep + (scroll % rowStep);
      for (let c = -1; c <= cols + 1; c++) {
        const cx = c * cell + offsetX;
        ctx.fillStyle = palette[(r + c + cols * 4) % palette.length];
        ctx.beginPath();
        ctx.arc(cx, yBase, radius, Math.PI, Math.PI * 2);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

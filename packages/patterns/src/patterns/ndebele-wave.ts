import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Gable Columns',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * ndebele-wave — Ndebele house-painting gables (stepped zig-zag bars) with a
 * vertical displacement wave rolling left-to-right, so the painted bands ripple
 * up and down like a flag of mural geometry.
 *
 * Motion: each column's vertical offset = amp·sin(phase − colX), with phase an
 * integer-cycle loop, so the wave shape at t=0 equals that at t=4s (seamless).
 */
// scheme-mode: indexed — stacked gable bars step through fgColors
export const ndebeleWave: PatternGenerator = {
  name: 'ndebele-wave',
  displayName: 'Ndebele Wave',
  description: 'Ndebele house-painting gables of stepped zig-zag bars with a vertical wave rolling left to right, the bold mural bands rippling up and down like geometry caught in a breeze',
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
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colW = width / columns;
    // Granularity controls how many stacked bars fill each column.
    const bars = Math.max(3, Math.floor(6 * granularity));
    const barH = height / bars;
    const amp = barH * 0.6;

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let c = -1; c < columns + 4; c++) {
      if (c >= columns + 1) break;
      const x = c * colW;
      const offset = amp * Math.sin(phase - (c / columns) * Math.PI * 4);
      for (let b = -1; b < bars + 2; b++) {
        const y = b * barH + offset;
        ctx.fillStyle = palette[wrapIndex(b + c, palette.length)];
        // Stepped gable: a bar with a notched top edge.
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + colW * 0.5, y - barH * 0.35);
        ctx.lineTo(x + colW, y);
        ctx.lineTo(x + colW, y + barH);
        ctx.lineTo(x + colW * 0.5, y + barH * 0.65);
        ctx.lineTo(x, y + barH);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Line Rows',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'dashLength',
    label: 'Dash Length',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * marching-ants — horizontal dashed rules whose dash pattern slides steadily
 * along each line, the classic "marching ants" selection-marquee crawl.
 *
 * Motion: the dash offset advances by exactly one dash+gap period over the 4s
 * loop, so the dashes crawl continuously and the t=0 frame equals the t=4s
 * frame (seamless).
 */
// scheme-mode: indexed — each dashed row picks a different fgColor
export const marchingAnts: PatternGenerator = {
  name: 'marching-ants',
  displayName: 'Marching Ants',
  description: 'Rows of dashed rules whose dashes crawl steadily sideways like the marching-ants marquee of a selection tool',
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
    const dashLength = getParam(options, paramDefs, 'dashLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity multiplies row density and tightens the dash pitch.
    const lineRows = Math.max(2, Math.round(rows * granularity));
    const dash = Math.max(2, dashLength / granularity);
    const gap = dash;
    const period = dash + gap;
    const rowGap = height / lineRows;
    const lineW = Math.max(1, rowGap * 0.32);

    const phase = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);
    const offset = phase * period;

    for (let r = 0; r <= lineRows; r++) {
      const y = (r + 0.5) * rowGap;
      ctx.fillStyle = palette[r % palette.length];
      // Alternate adjacent rows scroll in opposite directions for a livelier crawl.
      const dir = r % 2 === 0 ? 1 : -1;
      // Over-scan +4 dashes past the right edge so the wrap is never visible.
      for (let x = -period * 2; x < width + period * 2; x += period) {
        const px = x + dir * offset;
        ctx.fillRect(px, y - lineW / 2, dash, lineW);
      }
    }
  },
};

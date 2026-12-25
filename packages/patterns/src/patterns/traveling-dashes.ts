import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Dash Columns',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'dashLength',
    label: 'Dash Length',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * traveling-dashes — vertical columns of stacked dashes that travel UP and DOWN
 * their lanes, alternate columns moving in opposite directions, like a column
 * of LED segments chasing each other.
 *
 * Motion: each column's dash offset advances exactly one dash+gap period over
 * the 4s loop, so the dashes chase continuously and the t=0 frame equals the
 * t=4s frame (seamless). Vertical travel distinguishes it from marching-ants'
 * horizontal crawl.
 */
// scheme-mode: indexed — each column of dashes takes a different fgColor
export const travelingDashes: PatternGenerator = {
  name: 'traveling-dashes',
  displayName: 'Traveling Dashes',
  description: 'Columns of stacked dashes chase up and down their lanes in alternating directions like racing LED segments',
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
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const dashLength = getParam(options, paramDefs, 'dashLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity multiplies column density and tightens the dash pitch.
    const colCount = Math.max(2, Math.round(cols * granularity));
    const colGap = width / colCount;
    const lineW = Math.max(1, colGap * 0.4);
    const dash = Math.max(2, dashLength / granularity);
    const gap = dash * 0.8;
    const period = dash + gap;
    const phaseNorm = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);
    const offset = phaseNorm * period;

    for (let c = 0; c < colCount; c++) {
      const cx = (c + 0.5) * colGap;
      // Alternate columns chase in opposite vertical directions.
      const dir = c % 2 === 0 ? 1 : -1;
      ctx.fillStyle = palette[c % palette.length];
      // Over-scan +4 dashes past both ends so the wrap is never visible.
      for (let y = -period * 2; y < height + period * 2; y += period) {
        const py = y + dir * offset;
        ctx.fillRect(cx - lineW / 2, py, lineW, dash);
      }
    }
  },
};

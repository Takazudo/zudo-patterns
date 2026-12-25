import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lines',
    label: 'Line Count',
    min: 6,
    max: 36,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'squeeze',
    label: 'Squeeze',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * accordion-spacing — vertical lines whose horizontal SPACING compresses on one
 * side and expands on the other, with the compression node travelling across,
 * so the lines fan in and out like the bellows of an accordion.
 *
 * Motion: the compression node's position advances one full width over the 4s
 * loop and wraps, so the bellows pumps continuously and the t=0 frame equals
 * the t=4s frame (seamless). Line COUNT is fixed — only the gaps breathe.
 */
// scheme-mode: indexed — each line takes a different fgColor
export const accordionSpacing: PatternGenerator = {
  name: 'accordion-spacing',
  displayName: 'Accordion Spacing',
  description: 'Vertical lines bunch and splay as a compression node travels across, fanning in and out like accordion bellows',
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
    const lines = Math.round(getParam(options, paramDefs, 'lines'));
    const squeeze = getParam(options, paramDefs, 'squeeze');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity multiplies line density.
    const count = Math.max(3, Math.round(lines * granularity));
    const phaseNorm = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);

    // Warp the uniform [0,1] line positions through a travelling cosine so the
    // local density peaks at the moving node, then map back to pixels.
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      // Cumulative warp: shift each line toward the travelling node.
      const warp = (squeeze / (Math.PI * 2)) * Math.sin((t - phaseNorm) * Math.PI * 2);
      const x = (t + warp) * width;
      const lineW = Math.max(1, (width / count) * 0.35);
      ctx.fillStyle = palette[i % palette.length];
      ctx.fillRect(x - lineW / 2, 0, lineW, height);
    }
  },
};

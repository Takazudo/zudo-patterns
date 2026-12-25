import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineCount',
    label: 'Line Count',
    min: 24,
    max: 160,
    step: 4,
    defaultValue: 72,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * concentration-pulse — manga shūchūsen (集中線) speed-lines radiating to a focal
 * point, whose inner ends throb in and out so the burst of emphasis pulses with
 * dramatic energy rather than sitting frozen.
 *
 * Motion: a sine on loopPhase drives the inner-radius of every line plus a
 * rotating gap so the converging ring breathes; seamless across the 4s loop.
 */
// scheme-mode: indexed — alternating spokes pick successive fgColors for ink/contrast
export const concentrationPulse: PatternGenerator = {
  name: 'concentration-pulse',
  displayName: 'Concentration Pulse',
  description: 'Manga speed-lines converging on a focal point whose inner ends throb inward and outward, pulsing the burst of dramatic emphasis',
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
    const lineCount = Math.round(getParam(options, paramDefs, 'lineCount'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, pulseCycles);

    // Granularity scales spoke density: higher granularity = more, thinner lines.
    const lines = Math.max(8, Math.round(lineCount * granularity));
    const cx = width / 2;
    const cy = height / 2;
    const outer = Math.hypot(width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const pulse = 0.5 + 0.5 * Math.sin(phase);
    // Inner radius breathes between a tight and a wide focal clearing.
    const innerBase = (Math.min(width, height) / 8) * (0.4 + pulse * 1.1);

    for (let i = 0; i < lines + 4; i++) {
      const a = (i / lines) * Math.PI * 2;
      // Each wedge tapers from a fat outer base to the focal point.
      const halfW = (Math.PI / lines) * (0.35 + 0.25 * Math.sin(phase + a * 3));
      const inner = innerBase * (0.7 + 0.6 * Math.abs(Math.sin(a * 5 + phase)));

      const ix0 = cx + Math.cos(a - halfW) * inner;
      const iy0 = cy + Math.sin(a - halfW) * inner;
      const ix1 = cx + Math.cos(a + halfW) * inner;
      const iy1 = cy + Math.sin(a + halfW) * inner;
      const ox0 = cx + Math.cos(a - halfW) * outer;
      const oy0 = cy + Math.sin(a - halfW) * outer;
      const ox1 = cx + Math.cos(a + halfW) * outer;
      const oy1 = cy + Math.sin(a + halfW) * outer;

      ctx.fillStyle = palette[i % palette.length];
      ctx.beginPath();
      ctx.moveTo(ix0, iy0);
      ctx.lineTo(ox0, oy0);
      ctx.lineTo(ox1, oy1);
      ctx.lineTo(ix1, iy1);
      ctx.closePath();
      ctx.fill();
    }
  },
};

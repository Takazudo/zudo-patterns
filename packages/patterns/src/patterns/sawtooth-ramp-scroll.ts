import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rampHeight',
    label: 'Ramp Height',
    min: 8,
    max: 32,
    step: 1,
    defaultValue: 18,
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
 * sawtooth-ramp-scroll — rows of solid filled sawtooth ramps (each tooth a
 * right-triangle ramp rising then dropping sharply) that scroll horizontally, so
 * the asymmetric ramps slide steadily across the field.
 *
 * Motion: the horizontal offset advances an integer number of ramp periods over
 * the 4s loop so the saw profile re-registers seamlessly. The FILLED asymmetric
 * ramp (vs symmetric zigzag stroke) distinguishes this from marching-zigzag.
 */
// scheme-mode: indexed — each ramp row picks a palette color by its row index
export const sawtoothRampScroll: PatternGenerator = {
  name: 'sawtooth-ramp-scroll',
  displayName: 'Sawtooth Ramp Scroll',
  description: 'Rows of filled asymmetric sawtooth ramps sliding horizontally, each tooth rising gradually then dropping off a cliff',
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
    const rampHeight = getParam(options, paramDefs, 'rampHeight');
    const scrollCycles = Math.round(getParam(options, paramDefs, 'scrollCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the ramp period: higher = shorter, denser ramps.
    const period = Math.max(14, Math.round(48 / granularity));
    const rowPitch = rampHeight + 6;

    const phase = loopPhase(options.timeSec, 4, scrollCycles);
    const scrollX = (phase / (2 * Math.PI)) * period;

    const rows = Math.ceil(height / rowPitch) + 4;
    const teeth = Math.ceil(width / period) + 4;
    for (let r = -2; r < rows; r++) {
      const baseY = r * rowPitch;
      ctx.fillStyle = palette[((r % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      for (let t = -2; t < teeth; t++) {
        const x0 = t * period + scrollX;
        // Right-triangle ramp: rise across the period, vertical drop at the end.
        ctx.moveTo(x0, baseY + rampHeight);
        ctx.lineTo(x0 + period, baseY);
        ctx.lineTo(x0 + period, baseY + rampHeight);
        ctx.closePath();
      }
      ctx.fill();
    }
  },
};

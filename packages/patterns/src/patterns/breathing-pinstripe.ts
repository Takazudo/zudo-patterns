import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripes',
    label: 'Pinstripes',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'swell',
    label: 'Swell',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * breathing-pinstripe — a field of thin vertical pinstripes whose widths swell
 * and shrink in unison, so the whole suiting fabric seems to inhale and exhale.
 *
 * Motion: stripe width is modulated by a cosine of the loop phase (one full
 * breath over 4s), returning to its t=0 width at t=4s (seamless). No scroll —
 * the motion is pure thickness pulsing, distinct from the scrolling members.
 */
// scheme-mode: indexed — pinstripes cycle through fgColors on the bg field
export const breathingPinstripe: PatternGenerator = {
  name: 'breathing-pinstripe',
  displayName: 'Breathing Pinstripe',
  description: 'Thin vertical pinstripes swell and shrink in unison so the fabric appears to inhale and exhale in place',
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
    const stripes = Math.round(getParam(options, paramDefs, 'stripes'));
    const swell = getParam(options, paramDefs, 'swell');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity multiplies pinstripe density.
    const count = Math.max(2, Math.round(stripes * granularity));
    const pitch = width / count;
    const phase = loopPhase(options.timeSec, 4, 1);
    // Breath factor in [1-swell, 1+swell] band of the base half-pitch.
    const breath = 1 + swell * Math.cos(phase);
    const baseW = pitch * 0.4;
    const lineW = Math.max(1, baseW * breath);

    // Over-scan +4 stripes past the right edge for clean tiling at any width.
    for (let i = -2; i <= count + 2; i++) {
      const cx = (i + 0.5) * pitch;
      ctx.fillStyle = palette[((i % palette.length) + palette.length) % palette.length];
      ctx.fillRect(cx - lineW / 2, 0, lineW, height);
    }
  },
};

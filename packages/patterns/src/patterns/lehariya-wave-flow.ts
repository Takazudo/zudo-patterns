import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Wave Bands',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  granularityParam(),
];

/**
 * lehariya-wave-flow — the diagonal zig-zag "wave" stripes of Rajasthani
 * leheriya tie-dye, here flowing: each diagonal band of dye crests and troughs
 * are made by a sine displacement that scrolls along the diagonal, so the wave
 * appears to ripple across the cloth like water (leheriya = "waves").
 *
 * Motion: the wave phase scrolls by `phase` over the 4s loop and the band
 * coloring breathes with `sin(band − phase)`, both seamless at t=4s.
 */
// scheme-mode: indexed — each dye band from fgColors, crest lerped toward bg
export const lehariyaWaveFlow: PatternGenerator = {
  name: 'lehariya-wave-flow',
  displayName: 'Leheriya Wave Flow',
  description: 'Diagonal leheriya tie-dye wave bands that ripple across the cloth, each crest and trough scrolling like water as the dye lines undulate',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const diag = width + height;
    const bandW = diag / (bands * granularity);
    const amp = bandW * 0.45;
    const phase = loopPhase(options.timeSec, 4, 1);

    // Draw the diagonal wave bands as filled polylines down/right.
    const step = Math.max(2, Math.min(width, height) / 48);
    for (let b = -2; b < bands * granularity + 4; b++) {
      const ink = palette[((b % palette.length) + palette.length) % palette.length];
      // Breathing brightness travels band-to-band.
      const breathe = 0.5 + 0.5 * Math.sin(b * 0.6 - phase);
      ctx.fillStyle = lerpColor(lerpColor(ink, bg, 0.15), bg, breathe * 0.45);
      ctx.beginPath();
      let first = true;
      // Top edge of this band, walking along the anti-diagonal.
      for (let s = -diag; s <= diag; s += step) {
        // Position along diagonal axis, with scrolling sine ripple.
        const off = b * bandW + amp * Math.sin(s / bandW * Math.PI + phase * 2);
        const x = s * 0.5 + off;
        const y = -s * 0.5 + off;
        if (first) {
          ctx.moveTo(x, y);
          first = false;
        } else {
          ctx.lineTo(x, y);
        }
      }
      // Bottom edge of band returns along the next band offset.
      for (let s = diag; s >= -diag; s -= step) {
        const off = (b + 1) * bandW + amp * Math.sin(s / bandW * Math.PI + phase * 2);
        const x = s * 0.5 + off;
        const y = -s * 0.5 + off;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};

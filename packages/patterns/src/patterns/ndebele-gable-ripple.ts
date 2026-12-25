import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gables',
    label: 'Gable Count',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * ndebele-gable-ripple — a row of bold Ndebele house-gable triangles whose peak
 * heights ripple up and down in a traveling wave, so the painted gable wall seems
 * to breathe as a swell runs along it from one side to the other.
 *
 * Motion: each gable's apex height follows `sin(phase − col)` over the 4s loop; a
 * phase offset puts t=0 mid-ripple so the still frame differs from later frames,
 * and the wave returns to its t=0 shape at t=4s (seamless).
 */
// scheme-mode: indexed — alternating gable fill + outline colours from fgColors
export const ndebeleGableRipple: PatternGenerator = {
  name: 'ndebele-gable-ripple',
  displayName: 'Ndebele Gable Ripple',
  description: 'A row of bold Ndebele house-gable triangles whose peak heights ripple up and down as a swell travels along the painted wall from one side to the other',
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
    const gables = Math.round(getParam(options, paramDefs, 'gables'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colW = width / gables;
    // Granularity controls how many stacked gable bands run down the wall.
    const bands = Math.max(2, Math.floor(3 * granularity));
    const bandH = height / bands;

    // Quarter-cycle offset so t=0 is mid-ripple (not at a sine zero/peak).
    const phase = loopPhase(options.timeSec, 4, 1) + Math.PI / 2;

    for (let band = 0; band < bands; band++) {
      const yTop = band * bandH;
      const fill = palette[band % palette.length];
      const outline = palette[(band + 3) % palette.length];
      for (let g = -2; g < gables + 2; g++) {
        const x0 = g * colW;
        const xMid = x0 + colW / 2;
        const x1 = x0 + colW;
        // Apex height ripples; clamp so it stays inside the band.
        const ripple = 0.5 + 0.5 * Math.sin(phase - g * 0.9 + band * 0.6);
        const peakY = yTop + bandH * (0.85 - 0.65 * ripple);
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.moveTo(x0, yTop + bandH);
        ctx.lineTo(xMid, peakY);
        ctx.lineTo(x1, yTop + bandH);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = outline;
        ctx.lineWidth = Math.max(1, colW * 0.06);
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
    }
  },
};

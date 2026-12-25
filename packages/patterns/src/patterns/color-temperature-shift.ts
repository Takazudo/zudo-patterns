import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tilt',
    label: 'Sweep Tilt',
    min: -1,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'contrast',
    label: 'Temperature Contrast',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  granularityParam(),
];

/**
 * color-temperature-shift — the whole field sweeps slowly between a "warm" and a
 * "cool" foreground color, with the warm/cool boundary gliding diagonally across
 * the canvas like changing daylight.
 *
 * Motion: a moving diagonal threshold (driven by cos(phase)) crosses the canvas
 * once per 4s loop while the two tint colors swap, returning to t=0 at t=4s.
 */
// scheme-mode: indexed — warm and cool fg tints sweep across the field
export const colorTemperatureShift: PatternGenerator = {
  name: 'color-temperature-shift',
  displayName: 'Color Temperature Shift',
  description: 'The field sweeps between warm and cool palette tints as the boundary glides diagonally like changing daylight',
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
    const tilt = getParam(options, paramDefs, 'tilt');
    const contrast = getParam(options, paramDefs, 'contrast');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const warm = palette[0];
    const cool = palette[Math.min(1, palette.length - 1)];

    const phase = loopPhase(options.timeSec, 4, 1);
    // cos sweeps the boundary fully one way and back, distinct across the half-loop.
    const sweep = Math.cos(phase);

    // Granularity scales the number of bands resolving the gradient sweep.
    const cells = Math.max(24, Math.floor(80 * granularity));
    const cw = width / cells + 1;

    for (let c = 0; c <= cells; c++) {
      const x = (c / cells) * width;
      // Diagonal coordinate (X plus tilted Y contribution), normalised to 0..1.
      const u = (x / width) + tilt * 0.5;
      // Moving threshold: where along u the warm→cool transition currently sits.
      const threshold = 0.5 + 0.5 * sweep;
      // Smooth blend across the boundary, widened/narrowed by contrast.
      const edge = 0.5 / Math.max(0.05, contrast);
      const t = Math.min(1, Math.max(0, (u - threshold) / (2 * edge) + 0.5));
      const top = lerpColor(warm, cool, t);
      // Add a vertical temperature gradient too so the tilt is visible.
      const bottom = lerpColor(cool, warm, Math.min(1, Math.max(0, t + tilt * 0.3)));
      const grad = ctx.createLinearGradient(0, 0, 0, height);
      grad.addColorStop(0, top);
      grad.addColorStop(1, bottom);
      ctx.fillStyle = grad;
      ctx.fillRect(x, 0, cw, height);
    }
  },
};

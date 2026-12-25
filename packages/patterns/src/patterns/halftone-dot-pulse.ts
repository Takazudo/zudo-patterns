import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotSpacing',
    label: 'Dot Spacing',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * halftone-dot-pulse — a square halftone dot grid whose dot radii breathe in and
 * out together, driven by a single shared sine so the whole field swells like a
 * lung. Distinct from the static `halftone` (fixed-radius) member: here every dot
 * pulses, not just a per-dot tone map.
 *
 * Motion: dot radius = base · (0.45 + 0.55·(1−cos(phase))/2); phase loops an integer
 * number of cycles over 4s so t=0 ≡ t=4s. Using (1−cos) (not sin) makes the swell
 * peak at the loop midpoint instead of returning to zero there, so the still-frame
 * (t=0, thinnest) and the mid-loop frame are clearly distinct.
 */
// scheme-mode: indexed — dots cycle through fgColors row by row
export const halftoneDotPulse: PatternGenerator = {
  name: 'halftone-dot-pulse',
  displayName: 'Halftone Dot Pulse',
  description: 'A square halftone screen whose ink dots swell and shrink in unison like a breathing lung, pulsing brighter then thinner each loop',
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
    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(4, getParam(options, paramDefs, 'dotSpacing') / granularity);
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));

    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const swell = 0.45 + 0.55 * (1 - Math.cos(phase)) / 2;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const baseR = spacing * 0.42;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const cx = gx * spacing + spacing / 2;
        const cy = gy * spacing + spacing / 2;
        ctx.fillStyle = palette[gy % palette.length];
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.2, baseR * swell), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};

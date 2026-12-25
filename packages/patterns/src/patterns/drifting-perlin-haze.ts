import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm, lerpColor, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'octaves',
    label: 'Cloud Detail',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'density',
    label: 'Haze Density',
    min: 0.3,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * drifting-perlin-haze — soft, billowing perlin/fBm clouds rendered as a smooth
 * alpha haze (continuous, NOT banded) that slowly drifts across the canvas like
 * mist over water.
 *
 * Motion: the noise SAMPLE point orbits a small circle in noise-space
 * (cos(phase), sin(phase)) so one integer orbit over the 4s loop returns the
 * field to its origin — t=0 ≡ t=4s (seamless). t=0 is the still keyframe. Distinct
 * from flowing-noise-drift (hard color bands): here the noise drives a continuous
 * alpha blend between two haze tones, giving feathered, gradient cloud edges.
 */
// scheme-mode: blended — haze opacity lerps a single cloud tone over the bg
export const driftingPerlinHaze: PatternGenerator = {
  name: 'drifting-perlin-haze',
  displayName: 'Drifting Perlin Haze',
  description: 'Soft billowing fractal-noise clouds rendered as a feathered alpha haze that slowly drifts across the canvas like mist, with continuous gradient edges instead of hard color bands',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs. Per-pixel fBm — medium tier.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'medium',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const octaves = Math.round(getParam(options, paramDefs, 'octaves'));
    const density = getParam(options, paramDefs, 'density');
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the spatial frequency of the cloud field: higher
    // granularity = finer, busier wisps; lower = broad, soft billows.
    const freq = 0.018 * granularity;
    // rand is STRUCTURAL ONLY — it seeds the (fixed) noise permutation table.
    const noise = createNoise2D(options.rand);

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    // Sample point orbits a circle in noise-space so the haze loops seamlessly.
    const driftRadius = 1.5;
    const ox = driftRadius * Math.cos(phase);
    const oy = driftRadius * Math.sin(phase);

    // Two-tone haze: lighten the cloud toward a brighter fg as density rises.
    const hazeLo = fgColors.length > 0 ? fgColors[0] : bg;
    const hazeHi = fgColors.length > 1 ? fgColors[1] : (fgColors[0] ?? bg);

    // Cell size derived from granularity; +4 over-tile margin keeps edges filled.
    const cell = Math.max(2, Math.round(4 / Math.max(0.5, granularity)));
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = gx * cell;
        const py = gy * cell;
        const n = fbm(noise, px * freq + ox, py * freq + oy, octaves);
        // Map [-1,1] → [0,1], then apply density as a soft opacity curve.
        const v = (n + 1) * 0.5;
        const alpha = Math.min(1, Math.max(0, v * density));
        if (alpha <= 0.01) continue;
        // Denser cores blend toward the brighter haze tone.
        const tone = lerpColor(hazeLo, hazeHi, v);
        ctx.fillStyle = withAlpha(tone, alpha);
        ctx.fillRect(px, py, cell, cell);
      }
    }
  },
};

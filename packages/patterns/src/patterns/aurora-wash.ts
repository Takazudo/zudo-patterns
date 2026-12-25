import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'curtains',
    label: 'Curtain Bands',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'waviness',
    label: 'Waviness',
    min: 0.1,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * aurora-wash — soft vertical curtains of color that drift and undulate like an
 * aurora, sampled from looped 2D noise so the bands swell and sway.
 *
 * Motion: noise is sampled on a circle in noise-space whose angle advances one
 * full turn over 4s, so the field returns exactly to its t=0 state at t=4s.
 */
// scheme-mode: semantic — bg base with fgColors layered as drifting curtains
export const auroraWash: PatternGenerator = {
  name: 'aurora-wash',
  displayName: 'Aurora Wash',
  description: 'Soft vertical curtains of color drift and undulate across the canvas like a slow aurora borealis',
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

    const { width, height, rand } = options;
    const curtains = Math.round(getParam(options, paramDefs, 'curtains'));
    const waviness = getParam(options, paramDefs, 'waviness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    // Granularity scales the spatial noise frequency: higher = finer detail.
    const noiseScale = 0.004 * granularity;
    const phase = loopPhase(options.timeSec, 4, 1);
    const cosP = Math.cos(phase);
    const sinP = Math.sin(phase);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const step = 2;
    for (let x = 0; x < width; x += step) {
      // Sample looped noise to bend the curtain horizontally per column.
      const nx = x * noiseScale;
      const drift = noise(nx + cosP * 1.5, sinP * 1.5) * waviness;
      const u = ((x / width) + drift) * curtains;
      const lo = ((Math.floor(u) % palette.length) + palette.length) % palette.length;
      const hi = (lo + 1) % palette.length;
      const frac = u - Math.floor(u);
      // Vertical brightness wobble adds the curtain swell.
      const swell = 0.5 + 0.5 * noise(nx * 0.5, sinP * 1.5 + 4.2);
      const col = lerpColor(palette[lo], palette[hi], frac);
      ctx.fillStyle = lerpColor(bg, col, 0.35 + 0.65 * swell);
      ctx.fillRect(x, 0, step + 1, height);
    }
  },
};

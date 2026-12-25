import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'veinFrequency',
    label: 'Vein Frequency',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'turbulence',
    label: 'Turbulence',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.8,
  },
  {
    type: 'slider',
    key: 'flowCycles',
    label: 'Flow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * marble-vein-flow — turbulence-warped marble veins (sinusoidal bands distorted
 * by fBm) whose warp slowly flows, so the veins ripple and breathe like liquid
 * stone rather than sitting frozen.
 *
 * Motion: the turbulence sample offset orbits a circle in noise-space
 * (cos(phase), sin(phase)). One integer orbit over the 4s loop returns the warp
 * to its origin, so t=0 ≡ t=4s (seamless). t=0 is the still keyframe. The vein
 * COUNT/positions are fixed (structural); only the warp animates.
 */
// scheme-mode: blended — vein intensity lerps between two fgColors
export const marbleVeinFlow: PatternGenerator = {
  name: 'marble-vein-flow',
  displayName: 'Marble Vein Flow',
  description: 'Turbulence-warped marble veins that ripple and flow like molten stone as the distortion field orbits, blending two palette tones along each vein',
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
    const veinFrequency = Math.round(getParam(options, paramDefs, 'veinFrequency'));
    const turbulence = getParam(options, paramDefs, 'turbulence');
    const flowCycles = Math.round(getParam(options, paramDefs, 'flowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the spatial frequency of the turbulence noise: higher
    // granularity = finer, more fractured veins; lower = broad smooth swirls.
    const turbFreq = 0.02 * granularity;
    // rand is STRUCTURAL ONLY — seeds the noise permutation table.
    const noise = createNoise2D(options.rand);

    const phase = loopPhase(options.timeSec, 4, flowCycles);
    // Warp offset orbits a circle so the flow loops seamlessly.
    const flowRadius = 1.4;
    const ox = flowRadius * Math.cos(phase);
    const oy = flowRadius * Math.sin(phase);

    const veinLo = fgColors.length > 0 ? fgColors[0] : bg;
    const veinHi = fgColors.length > 1 ? fgColors[1] : (fgColors[0] ?? bg);

    // Step size derived from granularity; +4 over-scan keeps the field full-bleed.
    const step = Math.max(1, Math.round(3 / Math.max(0.5, granularity)));
    const overscan = step * 4;

    for (let py = -overscan; py < height + overscan; py += step) {
      for (let px = -overscan; px < width + overscan; px += step) {
        // Turbulence displaces the vein coordinate; the orbiting offset animates it.
        const t = fbm(noise, px * turbFreq + ox, py * turbFreq + oy, 4) * turbulence;
        // Marble veins: a sine of the displaced x-coordinate.
        const veins = Math.sin((px / width) * Math.PI * veinFrequency + t * Math.PI);
        const intensity = (veins + 1) * 0.5;
        ctx.fillStyle = lerpColor(veinLo, veinHi, intensity);
        ctx.fillRect(px, py, step, step);
      }
    }
  },
};

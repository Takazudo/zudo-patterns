import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rings',
    label: 'Ripple Rings',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Thickness',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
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
 * ripple-rings-pulse — concentric circular ripples that emanate outward from a
 * point dropped into still water: rings are born at the centre, expand, and
 * fade at the rim, then a new ring takes their place — a single drop on loop.
 *
 * Motion: each ring's radius = ((i + phaseFrac) mod count) · spacing, so as
 * `phase` advances the whole ring set slides outward by exactly one ring over
 * the loop, hiding the seam. rand only chooses ring colours.
 */
// scheme-mode: indexed — concentric ripple rings cycle through fgColors
export const rippleRingsPulse: PatternGenerator = {
  name: 'ripple-rings-pulse',
  displayName: 'Ripple Rings Pulse',
  description: 'Concentric circular ripples born at the centre, expanding and fading toward the rim like a single drop falling into still water on a loop',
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
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity packs more (tighter) rings into the same radius.
    const count = Math.max(3, Math.round(rings * granularity));
    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const phaseFrac = phase / (Math.PI * 2);

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    const spacing = maxR / count;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    ctx.lineCap = 'round';
    // Draw outward-expanding rings; each frame the set slides out by one ring.
    for (let i = count + 3; i >= 0; i--) {
      const r = ((i + phaseFrac) % (count + 1)) * spacing;
      if (r <= 0.5) continue;
      // Fade thickness as the ring nears the rim, like a real ripple weakening.
      const fade = 1 - r / maxR;
      ctx.strokeStyle = palette[i % palette.length];
      ctx.lineWidth = Math.max(0.5, spacing * ringWidth * fade * 2);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'arches',
    label: 'Arch Count',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'breathDepth',
    label: 'Breath Depth',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * breathing-arches — a stack of nested semicircular arches centred on the
 * bottom edge whose radii swell and contract together, so the whole arcade
 * appears to inhale and exhale in place (no translation).
 *
 * Motion: each arch radius is scaled by 1 + breathDepth·sin(phase + ring·k),
 * with `phase` running an integer number of breath cycles over the 4s loop, so
 * the field returns to its starting size at t=4s. rand only sets arch colours.
 */
// scheme-mode: indexed — concentric arches cycle through fgColors outward
export const breathingArches: PatternGenerator = {
  name: 'breathing-arches',
  displayName: 'Breathing Arches',
  description: 'A stack of nested semicircular arches whose radii swell and contract together so the arcade appears to inhale and exhale in place',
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
    const arches = Math.round(getParam(options, paramDefs, 'arches'));
    const breathDepth = getParam(options, paramDefs, 'breathDepth');
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity packs more (thinner) arches into the same span.
    const count = Math.max(3, Math.round(arches * granularity));
    const phase = loopPhase(options.timeSec, 4, breathCycles);

    const cx = width / 2;
    const cy = height;
    const maxR = Math.hypot(width, height) * 0.95;
    const baseStep = maxR / count;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Draw outermost-first so inner arches paint on top (filled half-discs).
    for (let i = count + 3; i >= 0; i--) {
      const breath = 1 + breathDepth * Math.sin(phase + i * 0.5);
      const r = baseStep * (i + 1) * breath;
      ctx.fillStyle = palette[i % palette.length];
      ctx.beginPath();
      ctx.moveTo(cx - r, cy);
      ctx.arc(cx, cy, r, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
    }
  },
};

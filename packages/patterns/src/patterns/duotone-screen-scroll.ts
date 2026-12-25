import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineSpacing',
    label: 'Line Spacing',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'angleDegrees',
    label: 'Screen Angle',
    min: 0,
    max: 90,
    step: 5,
    defaultValue: 45,
  },
  {
    type: 'slider',
    key: 'scrollCycles',
    label: 'Scroll Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * duotone-screen-scroll — a single-angle line screen whose tone modulates between two
 * duotone inks. The whole rule pattern scrolls perpendicular to its lines, so light
 * and dark bands roll continuously across the canvas like a newsprint screen pulled
 * under the platen.
 *
 * Motion: a sine tone wave indexed by the rule's perpendicular coordinate is phase-
 * shifted by `scroll`, advancing integer cycles over 4s (seamless). Phase offset puts
 * the wave mid-travel at t=0 so the still and mid frames differ.
 */
// scheme-mode: indexed — duotone blend between two fg inks per rule
export const duotoneScreenScroll: PatternGenerator = {
  name: 'duotone-screen-scroll',
  displayName: 'Duotone Screen Scroll',
  description: 'A tilted duotone line screen whose light and dark ink bands roll continuously across the canvas as the rule pattern scrolls under the press',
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
    const spacing = Math.max(4, getParam(options, paramDefs, 'lineSpacing') / granularity);
    const angle = (getParam(options, paramDefs, 'angleDegrees') * Math.PI) / 180;
    const scrollCycles = Math.round(getParam(options, paramDefs, 'scrollCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const inkA = palette[0];
    const inkB = palette[1 % palette.length];

    // Phase offset of π/2 places the tone wave mid-travel at t=0.
    const phase = loopPhase(options.timeSec, 4, scrollCycles) + Math.PI / 2;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    const diag = Math.hypot(width, height);
    const count = Math.ceil((diag * 2) / spacing) + 2;
    for (let i = -count; i < count; i++) {
      const y = i * spacing;
      // Tone follows a slow sine along the rule index, scrolled by phase.
      const tone = 0.5 + 0.5 * Math.sin((i / 6) * Math.PI - phase);
      const w = Math.max(1, spacing * (0.2 + 0.6 * tone));
      ctx.fillStyle = lerpColor(inkA, inkB, tone);
      ctx.fillRect(-diag, y - w / 2, diag * 2, w);
    }
    ctx.restore();
  },
};

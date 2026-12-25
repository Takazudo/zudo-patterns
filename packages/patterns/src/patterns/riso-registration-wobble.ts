import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotSpacing',
    label: 'Dot Spacing',
    min: 8,
    max: 28,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'wobbleAmount',
    label: 'Misregister Amount',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'wobbleCycles',
    label: 'Wobble Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * riso-registration-wobble — a Risograph-style multi-layer dot screen where each
 * colour layer is printed slightly out of registration. The misregistration offset
 * traces a small circle, so the layers wobble around each other the way cheap
 * duplicator presses drift between passes.
 *
 * Motion: each layer's offset = wobbleRadius · (cos, sin) of a layer-staggered angle
 * that completes integer cycles over 4s — seamless. Layer phases are staggered so the
 * still-frame (t=0) is already mid-wobble (offsets non-zero), not perfectly aligned.
 */
// scheme-mode: indexed — each riso layer takes a separate fg ink, drawn translucent
export const risoRegistrationWobble: PatternGenerator = {
  name: 'riso-registration-wobble',
  displayName: 'Riso Registration Wobble',
  description: 'A Risograph dot screen split into colour layers that print out of registration, each layer wobbling around the others on a small drifting circle',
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
    const spacing = Math.max(5, getParam(options, paramDefs, 'dotSpacing') / granularity);
    const wobbleAmount = getParam(options, paramDefs, 'wobbleAmount');
    const wobbleCycles = Math.round(getParam(options, paramDefs, 'wobbleCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const layerCount = Math.min(3, palette.length);
    const phase = loopPhase(options.timeSec, 4, wobbleCycles);
    const wobbleRadius = spacing * 0.4 * wobbleAmount;

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const baseR = spacing * 0.34;

    for (let layer = 0; layer < layerCount; layer++) {
      // Stagger each layer's wobble angle so t=0 has non-zero, distinct offsets.
      const a = phase + (layer * 2 * Math.PI) / layerCount + Math.PI / 4;
      const ox = Math.cos(a) * wobbleRadius;
      const oy = Math.sin(a) * wobbleRadius;
      ctx.fillStyle = withAlpha(palette[layer % palette.length], 0.6);
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          const cx = gx * spacing + spacing / 2 + ox;
          const cy = gy * spacing + spacing / 2 + oy;
          ctx.beginPath();
          ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};

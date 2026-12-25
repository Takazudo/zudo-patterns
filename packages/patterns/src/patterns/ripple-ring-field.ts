import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringSpacing',
    label: 'Ring Spacing',
    min: 5,
    max: 30,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'emitterCount',
    label: 'Emitter Count',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'fadeStrength',
    label: 'Fade Strength',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Ripple ring field — several ripple emitters scattered across the canvas, each
 * radiating concentric ring outlines that fade with distance, evoking raindrops
 * on water. Radial per-emitter, center-rooted at each source point.
 */
// scheme-mode: semantic — bg + ripple ring colors from fg pool
export const rippleRingField: PatternGenerator = {
  name: 'ripple-ring-field',
  displayName: 'Ripple Ring Field',
  description: 'Multiple ripple emitters radiating fading concentric ring outlines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringSpacing = getParam(options, paramDefs, 'ringSpacing') / granularity;
    const emitterCount = Math.max(1, Math.round(getParam(options, paramDefs, 'emitterCount')));
    const fadeStrength = getParam(options, paramDefs, 'fadeStrength');

    ctx.lineWidth = Math.max(1, ringSpacing * 0.18);
    const maxR = Math.hypot(width, height);

    for (let e = 0; e < emitterCount; e++) {
      const ex = rand() * width;
      const ey = rand() * height;
      const colorPick = Math.floor(rand() * fgColors.length);
      const baseColor = fgColors[colorPick % fgColors.length];

      const rings = Math.ceil(maxR / ringSpacing);
      for (let r = 1; r <= rings; r++) {
        const radius = r * ringSpacing;
        const alpha = Math.max(0.05, 1 - (r / rings) * fadeStrength);
        ctx.strokeStyle = withAlpha(baseColor, alpha);
        ctx.beginPath();
        ctx.arc(ex, ey, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};

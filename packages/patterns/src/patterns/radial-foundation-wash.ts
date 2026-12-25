import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'centerX',
    label: 'Center X',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'centerY',
    label: 'Center Y',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'falloff',
    label: 'Falloff',
    min: 0.5,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  // Granularity scales the number of concentric rings (smoothness).
  granularityParam({ label: 'Ring Granularity' }),
];

/**
 * Radial gradient wash — a soft glow blooming from a focal point out to the
 * edges, blending an inner foreground color into an outer one. Clean
 * Foundations background with an adjustable center and falloff curve.
 */
// scheme-mode: semantic — inner + outer fg endpoints from palette
export const radialFoundationWash: PatternGenerator = {
  name: 'radial-foundation-wash',
  displayName: 'Radial Foundation Wash',
  description: 'Soft radial glow blending from a focal point outward',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const centerX = getParam(options, paramDefs, 'centerX');
    const centerY = getParam(options, paramDefs, 'centerY');
    const falloff = getParam(options, paramDefs, 'falloff');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Pick inner and outer endpoint colors; consume rand() unconditionally.
    const innerIdx = Math.floor(rand() * fgColors.length);
    const outerIdx = Math.floor(rand() * fgColors.length);
    const inner = fgColors[innerIdx % fgColors.length];
    const outer = fgColors[(outerIdx + 1) % fgColors.length];

    const cx = centerX * width;
    const cy = centerY * height;

    // Max distance to any corner so the wash always reaches the farthest edge.
    let maxR = 0;
    for (const [px, py] of [[0, 0], [width, 0], [0, height], [width, height]]) {
      const d = Math.hypot(px - cx, py - cy);
      if (d > maxR) maxR = d;
    }
    maxR = maxR || 1;

    // Concentric rings drawn outer→inner (painter's order) for a smooth bloom.
    const rings = Math.max(16, Math.round(72 * granularity));
    for (let i = rings; i >= 0; i--) {
      const t0 = i / rings;
      const t = Math.pow(t0, falloff);
      ctx.fillStyle = lerpColor(inner, outer, t);
      ctx.beginPath();
      ctx.arc(cx, cy, t0 * maxR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

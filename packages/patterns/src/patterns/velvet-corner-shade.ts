import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // How dark the shaded corners become at their deepest.
  { type: 'slider', key: 'depth', label: 'Shade Depth', min: 0.15, max: 0.7, step: 0.05, defaultValue: 0.4 },
  // Reach of the corner shading toward the center (fraction of the diagonal).
  { type: 'slider', key: 'spread', label: 'Spread', min: 0.3, max: 0.9, step: 0.05, defaultValue: 0.6 },
  // Granularity raises the number of radial steps for a smoother velvet falloff.
  granularityParam({ label: 'Falloff Resolution' }),
];

/**
 * Velvet Corner Shade — a smooth field with deep soft shadow pooling in the four
 * corners and a luminous clear center, like the plush sheen of velvet catching
 * light. A richer, moodier cousin of the plain vignette.
 */
// scheme-mode: minimal-2 — flat bg base darkened in the corners with one fg tint
export const velvetCornerShade: PatternGenerator = {
  name: 'velvet-corner-shade',
  displayName: 'Velvet Corner Shade',
  description: 'Deep soft shadow pooling in the corners around a luminous clear center, like velvet sheen',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const depth = getParam(options, paramDefs, 'depth');
    const spread = getParam(options, paramDefs, 'spread');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Faint center bloom tint (consume rand() unconditionally for PRNG stability).
    const tintIdx = Math.floor(rand() * fgColors.length);
    const tint = fgColors[tintIdx % fgColors.length];
    const shade = darken(bg, 0.35);

    const minDim = Math.min(width, height);
    const r = minDim * spread;
    const steps = Math.max(4, Math.round(20 * granularity));

    // Shadow disc anchored at each corner, fading toward the center.
    const corners: Array<[number, number]> = [
      [0, 0], [width, 0], [0, height], [width, height],
    ];
    for (const [cx, cy] of corners) {
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        grad.addColorStop(t, withAlpha(shade, depth * Math.pow(1 - t, 1.8)));
      }
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }

    // Subtle warm bloom in the clear center.
    const bloom = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, minDim * 0.4);
    bloom.addColorStop(0, withAlpha(tint, 0.08));
    bloom.addColorStop(1, withAlpha(tint, 0));
    ctx.fillStyle = bloom;
    ctx.fillRect(0, 0, width, height);
  },
};

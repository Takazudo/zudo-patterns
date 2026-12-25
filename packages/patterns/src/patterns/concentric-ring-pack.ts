import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'bandSpacing',
    label: 'Band Spacing',
    type: 'slider',
    min: 8,
    max: 60,
    step: 1,
    defaultValue: 20,
  },
  granularityParam(),
];

/**
 * Concentric ring packing. Places rings of n tangent circles on concentric
 * annuli, with n increasing outward so discs stay kissing as radius grows.
 * Colored by band index.
 */
// scheme-mode: indexed
export const concentricRingPack: PatternGenerator = {
  name: 'concentric-ring-pack',
  displayName: 'Concentric Ring Packing',
  description: 'Annular bands each filled with a ring of equal tangent circles, the count per band rising outward so discs stay kissing as the radius grows.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(6, getParam(options, paramDefs, 'bandSpacing') / granularity);

    // Consume rand unconditionally for rotation
    const rotOffset = rand() * Math.PI * 2;

    const cx = width / 2;
    const cy = height / 2;
    const maxDist = Math.sqrt(cx * cx + cy * cy) + spacing;

    // Central circle
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2, spacing * 0.3), 0, Math.PI * 2);
    ctx.fillStyle = fgColors[0];
    ctx.fill();

    // For each concentric ring at radius R_k = k * spacing:
    // n_k circles each of radius r_k = pi * R_k / n_k (tangent around the ring)
    // For tangency: 2*r_k = 2 * R_k * sin(pi/n_k) => r_k = R_k * sin(pi/n_k)
    // We want circles touching neighbors: 2*r_k = spacing between adjacent circles on ring
    // Adjacent circles on ring of radius R separated by angle 2pi/n:
    // chord = 2*R*sin(pi/n), for tangency chord = 2*r => r = R*sin(pi/n)
    // To find n given target r: n = floor(pi / arcsin(r/R))
    // We use target circle radius = spacing/2 to match band spacing

    let bandIdx = 1;
    for (let R = spacing; R <= maxDist; R += spacing) {
      // Find n such that circles of radius r fit tangent in ring of radius R
      // r ~ spacing/2, n ~ pi*R/r
      const targetR = spacing / 2;
      let n = Math.max(3, Math.round(Math.PI * R / targetR));
      // Recalculate actual circle radius for this n
      const r = R * Math.sin(Math.PI / n);

      for (let i = 0; i < n; i++) {
        const angle = (i / n) * Math.PI * 2 + rotOffset;
        const px = cx + Math.cos(angle) * R;
        const py = cy + Math.sin(angle) * R;

        if (px + r < 0 || px - r > width || py + r < 0 || py - r > height) continue;

        ctx.beginPath();
        ctx.arc(px, py, Math.max(1, r), 0, Math.PI * 2);
        ctx.fillStyle = fgColors[bandIdx % fgColors.length];
        ctx.fill();
      }
      bandIdx++;
    }
  },
};

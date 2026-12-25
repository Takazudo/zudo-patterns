import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'shardCount', label: 'Shard Count', type: 'slider', min: 10, max: 120, step: 1, defaultValue: 45 },
  { key: 'facetSpread', label: 'Facet Spread', type: 'slider', min: 0.2, max: 1.2, step: 0.05, defaultValue: 0.6 },
  { key: 'highlightStrength', label: 'Highlight Strength', type: 'slider', min: 0, max: 0.6, step: 0.05, defaultValue: 0.3, advanced: true },
  granularityParam(),
];

/**
 * Crystal facet shards — overlapping angular triangular shards, each shaded
 * with a bright lit edge and a darkened opposite, giving a faceted cut-gem look.
 */
// scheme-mode: semantic — bg + shard colors from fg pool
export const crystalFacetShards: PatternGenerator = {
  name: 'crystal-facet-shards',
  displayName: 'Crystal Facet Shards',
  description: 'Overlapping angular crystal shards shaded like cut gemstone facets',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const shardCount = Math.round(getParam(options, paramDefs, 'shardCount'));
    const facetSpread = getParam(options, paramDefs, 'facetSpread');
    const highlight = getParam(options, paramDefs, 'highlightStrength');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Count-based: multiply element count by granularity squared.
    const count = Math.max(6, Math.floor(shardCount * granularity * granularity));
    const baseSize = (Math.min(width, height) / 6) * facetSpread;

    // Guarantee non-empty: draw one centered shard unconditionally first.
    {
      const cx = width / 2;
      const cy = height / 2;
      ctx.fillStyle = fgColors[0];
      ctx.beginPath();
      ctx.moveTo(cx, cy - baseSize);
      ctx.lineTo(cx + baseSize, cy + baseSize);
      ctx.lineTo(cx - baseSize, cy + baseSize);
      ctx.closePath();
      ctx.fill();
    }

    for (let i = 0; i < count; i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const rot = rand() * Math.PI * 2;
      const size = baseSize * (0.5 + rand());
      const colorIdx = Math.floor(rand() * fgColors.length);
      const lit = rand() > 0.5;
      const base = fgColors[colorIdx % fgColors.length];
      const fill = lit ? lighten(base, highlight) : darken(base, highlight * 0.8);

      const pts: [number, number][] = [];
      const sides = 3;
      for (let s = 0; s < sides; s++) {
        const a = rot + (s / sides) * Math.PI * 2;
        pts.push([cx + Math.cos(a) * size, cy + Math.sin(a) * size]);
      }
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let s = 1; s < pts.length; s++) ctx.lineTo(pts[s][0], pts[s][1]);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = darken(base, 0.4);
      ctx.lineWidth = Math.max(0.5, 1 / granularity);
      ctx.stroke();
    }
  },
};

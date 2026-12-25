import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base number of warm glow pools scattered low across the field.
  { type: 'slider', key: 'pools', label: 'Pool Count', min: 3, max: 18, step: 1, defaultValue: 8 },
  // Maximum pool radius as a fraction of the canvas min dimension.
  { type: 'slider', key: 'size', label: 'Pool Size', min: 0.15, max: 0.6, step: 0.05, defaultValue: 0.35 },
  // Peak glow opacity at each pool's hot core.
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.1, max: 0.6, step: 0.05, defaultValue: 0.3, advanced: true },
  // Granularity multiplies the pool count (count-based: base * g²).
  granularityParam({ label: 'Density' }),
];

/**
 * Ember Light Pool — soft warm pools of light gathering toward the lower field,
 * each a radial glow fading to transparent, overlapping into a smoldering wash.
 * Evokes the diffuse glow of embers settling at the bottom of a frame.
 */
// scheme-mode: semantic — bg base with warm glow pools drawn from the fg pool
export const emberLightPool: PatternGenerator = {
  name: 'ember-light-pool',
  displayName: 'Ember Light Pool',
  description: 'Soft warm pools of light gathering low in the field, overlapping into a smoldering wash',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const poolsBase = getParam(options, paramDefs, 'pools');
    const size = getParam(options, paramDefs, 'size');
    const glow = getParam(options, paramDefs, 'glow');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    // Count-based pattern: density scales with granularity squared.
    const poolCount = Math.max(1, Math.round(poolsBase * granularity * granularity));
    const maxR = minDim * size;

    // Pre-build pools, weighting vertical position toward the lower field.
    type Pool = { x: number; y: number; r: number; color: string; alpha: number };
    const pools: Pool[] = [];
    for (let i = 0; i < poolCount; i++) {
      const x = rand() * width;
      // Bias toward the bottom: square the upward random so most settle low.
      const yt = 1 - rand() * rand();
      const y = yt * height;
      const r = maxR * (0.4 + rand() * 0.6);
      const colorIdx = Math.floor(rand() * fgColors.length);
      const color = fgColors[colorIdx % fgColors.length];
      const alpha = glow * (0.5 + rand() * 0.5);
      pools.push({ x, y, r, color, alpha });
    }
    // Largest first so smaller, brighter cores layer on top.
    pools.sort((a, b) => b.r - a.r);

    for (const p of pools) {
      const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
      grad.addColorStop(0, withAlpha(p.color, p.alpha));
      grad.addColorStop(0.6, withAlpha(p.color, p.alpha * 0.4));
      grad.addColorStop(1, withAlpha(p.color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

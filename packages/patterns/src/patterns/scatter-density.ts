import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pointCount',
    label: 'Point Count',
    min: 100,
    max: 2000,
    step: 50,
    defaultValue: 600,
  },
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  {
    type: 'slider',
    key: 'clusterCount',
    label: 'Cluster Count',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Scatter Density Cloud — statistical scatter of points from a mixture of Gaussians.
 * Dots cluster where the distribution peaks and thin into the tails, like a sampled plot.
 */
// scheme-mode: semantic
export const scatterDensity: PatternGenerator = {
  name: 'scatter-density',
  displayName: 'Scatter Density Cloud',
  description: 'A statistical scatter of points clustering into a soft density cloud, dots crowding where the distribution peaks and thinning into the tails, like a sampled plot.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pointCount = Math.floor(getParam(options, paramDefs, 'pointCount') * granularity * granularity);
    const dotRadius = getParam(options, paramDefs, 'dotRadius') / granularity;
    const clusterCount = Math.max(1, Math.floor(getParam(options, paramDefs, 'clusterCount')));

    // Define Gaussian cluster centers
    const clusters: { cx: number; cy: number; sx: number; sy: number; color: string }[] = [];
    for (let k = 0; k < clusterCount; k++) {
      clusters.push({
        cx: rand() * width * 0.8 + width * 0.1,
        cy: rand() * height * 0.8 + height * 0.1,
        sx: (width * 0.1 + rand() * width * 0.15) / granularity,
        sy: (height * 0.1 + rand() * height * 0.15) / granularity,
        color: fgColors[k % fgColors.length],
      });
    }

    // Box-Muller transform for Gaussian samples
    function gaussRand(): number {
      const u1 = rand();
      const u2 = rand();
      return Math.sqrt(-2 * Math.log(Math.max(1e-10, u1))) * Math.cos(2 * Math.PI * u2);
    }

    // Draw points sampled from each cluster
    const perCluster = Math.max(1, Math.floor(pointCount / clusterCount));
    for (let k = 0; k < clusterCount; k++) {
      const c = clusters[k];
      ctx.fillStyle = withAlpha(c.color, 0.55);
      const n = k < clusterCount - 1 ? perCluster : pointCount - perCluster * k;
      for (let i = 0; i < n; i++) {
        const x = c.cx + gaussRand() * c.sx;
        const y = c.cy + gaussRand() * c.sy;
        if (x < -dotRadius || x > width + dotRadius || y < -dotRadius || y > height + dotRadius) continue;
        ctx.beginPath();
        ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};

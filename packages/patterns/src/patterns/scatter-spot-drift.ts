import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'density',
    label: 'Spot Density',
    min: 0.001,
    max: 0.02,
    step: 0.001,
    defaultValue: 0.006,
  },
  {
    type: 'slider',
    key: 'minRadius',
    label: 'Min Radius',
    min: 1,
    max: 10,
    step: 0.5,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'maxRadius',
    label: 'Max Radius',
    min: 4,
    max: 30,
    step: 0.5,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'drift',
    label: 'Drift Skew',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Scatter Spot Drift — randomly scattered round spots whose vertical placement
 * is skewed by a drift factor, giving a loose wind-blown sprinkle.
 */
// scheme-mode: semantic — bg + scattered spot colors from fg pool
export const scatterSpotDrift: PatternGenerator = {
  name: 'scatter-spot-drift',
  displayName: 'Scatter Spot Drift',
  description: 'Loosely scattered round spots with a wind-blown vertical drift',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const minRadius = getParam(options, paramDefs, 'minRadius');
    const maxRadius = getParam(options, paramDefs, 'maxRadius');
    const drift = getParam(options, paramDefs, 'drift');
    const granularity = getParam(options, paramDefs, 'granularity');

    const area = width * height;
    // Bound spot count to area; granularity scales size, so divide count to keep coverage.
    const rawCount = Math.floor(area * density / (granularity * granularity));
    const count = Math.min(area, Math.max(1, rawCount));

    const drawSpot = (cx: number, cy: number, t: number): void => {
      const idx = Math.floor(t * fgColors.length) % fgColors.length;
      const r = (minRadius + t * (maxRadius - minRadius)) * granularity;
      ctx.fillStyle = fgColors[idx];
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(0.75, r), 0, Math.PI * 2);
      ctx.fill();
    };

    // Always draw at least one spot dead-center so 64×64 is never empty.
    drawSpot(width / 2, height / 2, 0.6);

    for (let i = 0; i < count; i++) {
      const rx = rand();
      const ry = rand();
      const rt = rand();
      const cx = rx * width;
      const skew = (ry - 0.5) * drift;
      const cy = Math.min(height, Math.max(0, (ry + skew) * height));
      drawSpot(cx, cy, rt);
    }
  },
};

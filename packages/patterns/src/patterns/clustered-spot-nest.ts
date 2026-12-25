import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'nestCount',
    label: 'Nest Count',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'spotsPerNest',
    label: 'Spots Per Nest',
    min: 3,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'clusterRadius',
    label: 'Cluster Radius',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.15,
  },
  {
    type: 'slider',
    key: 'spotSize',
    label: 'Spot Size',
    min: 1,
    max: 10,
    step: 0.5,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Clustered Spot Nest — spots gathered into tight clusters around a handful of
 * nest centers, leaving open gaps between clusters.
 */
// scheme-mode: semantic — bg + clustered spots from fg pool
export const clusteredSpotNest: PatternGenerator = {
  name: 'clustered-spot-nest',
  displayName: 'Clustered Spot Nest',
  description: 'Spots gathered into tight clusters around scattered nest centers',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const nestCount = Math.round(getParam(options, paramDefs, 'nestCount'));
    const spotsPerNest = Math.round(getParam(options, paramDefs, 'spotsPerNest'));
    const clusterRadius = getParam(options, paramDefs, 'clusterRadius');
    const spotSize = getParam(options, paramDefs, 'spotSize') * getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const r = Math.max(0.75, spotSize / 2);
    const area = width * height;

    const drawSpot = (x: number, y: number, idx: number): void => {
      ctx.fillStyle = fgColors[idx % fgColors.length];
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    };

    // Guaranteed central spot.
    drawSpot(width / 2, height / 2, 0);

    let drawn = 0;
    for (let n = 0; n < nestCount; n++) {
      const nx = rand() * width;
      const ny = rand() * height;
      const colorIdx = Math.floor(rand() * fgColors.length);
      for (let s = 0; s < spotsPerNest; s++) {
        const a = rand() * Math.PI * 2;
        const dist = Math.sqrt(rand()) * clusterRadius * minDim;
        const x = nx + Math.cos(a) * dist;
        const y = ny + Math.sin(a) * dist;
        const wobble = rand();
        if (x < -r || x > width + r || y < -r || y > height + r) continue;
        drawSpot(x, y, colorIdx + (wobble < 0.4 ? 1 : 0));
        if (++drawn > area) return;
      }
    }
  },
};

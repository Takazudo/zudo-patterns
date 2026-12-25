import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'seedDensity',
    label: 'Cell Density',
    min: 8,
    max: 60,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'spotFill',
    label: 'Spot Fill',
    min: 0.25,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'jitter',
    label: 'Seed Jitter',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.85,
  },
];

/**
 * Voronoi Spot Mosaic — irregular organic spots laid on a jittered Voronoi-cell
 * grid. Each cell hosts one filled spot sized to fit inside the cell, so the
 * spots crowd densely where seeds cluster and spread where they thin out,
 * giving an organic non-uniform spotted-tile look distinct from a regular
 * polka grid. Granularity scales the seed count (count-based: base * g * g).
 */
// scheme-mode: semantic — bg + spot colors from fg pool
export const voronoiSpotMosaic: PatternGenerator = {
  name: 'voronoi-spot-mosaic',
  displayName: 'Voronoi Spot Mosaic',
  description:
    'Organic round spots on a jittered cellular grid, each sized to fit its Voronoi cell so spots crowd and thin like scattered pebbles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const seedDensity = getParam(options, paramDefs, 'seedDensity');
    const spotFill = getParam(options, paramDefs, 'spotFill');
    const jitter = getParam(options, paramDefs, 'jitter');

    // Count-based granularity: more seeds = finer mosaic.
    const targetSeeds = Math.max(4, Math.floor(seedDensity * granularity * granularity));
    const minDim = Math.min(width, height);
    const cell = minDim / Math.max(2, Math.sqrt(targetSeeds));

    type Seed = { x: number; y: number; ci: number };
    const seeds: Seed[] = [];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Consume rand() unconditionally for PRNG stability.
        const jx = (rand() * 2 - 1) * jitter * cell * 0.5;
        const jy = (rand() * 2 - 1) * jitter * cell * 0.5;
        const ci = Math.floor(rand() * fgColors.length);
        const x = (col + 0.5) * cell + jx;
        const y = (row + 0.5) * cell + jy;
        seeds.push({ x, y, ci });
      }
    }

    // For each seed, nearest-neighbour distance defines the spot radius so spots
    // shrink in crowded regions and grow in sparse ones (cellular sizing).
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[i];
      if (
        s.x < -cell ||
        s.x > width + cell ||
        s.y < -cell ||
        s.y > height + cell
      ) {
        continue;
      }
      let nearest = Infinity;
      for (let j = 0; j < seeds.length; j++) {
        if (j === i) continue;
        const dx = seeds[j].x - s.x;
        const dy = seeds[j].y - s.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < nearest) nearest = d2;
      }
      const radius = Math.max(0.5, (Math.sqrt(nearest) * 0.5) * spotFill);
      ctx.fillStyle = fgColors[s.ci % fgColors.length];
      ctx.beginPath();
      ctx.arc(s.x, s.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

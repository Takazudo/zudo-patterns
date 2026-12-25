import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  {
    key: 'discCount',
    label: 'Disc Count',
    type: 'slider',
    min: 20,
    max: 400,
    step: 1,
    defaultValue: 140,
  },
  {
    key: 'fillRatio',
    label: 'Fill Ratio',
    type: 'slider',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.92,
  },
  // Granularity (pgen#2095): disc count scales with granularity².
  granularityParam(),
  // Stroke contrast of the disc outline relative to bg.
  { type: 'slider', key: 'outlineDarken', label: 'Outline Darken', min: 0, max: 1, step: 0.05, defaultValue: 0.35, advanced: true },
];

/**
 * Weighted Disc Mosaic — a gap-filling disc packing where every scattered seed
 * becomes a disc sized to half the distance to its nearest neighbor, so large
 * discs claim open space and small discs nestle into the gaps between them.
 * Unlike recursive circle-packing this is a single nearest-neighbor weighting
 * pass — a packed mosaic of size-graded coins with no overlap.
 */
// scheme-mode: semantic — bg + graded disc fills from fg pool
export const weightedDiscMosaic: PatternGenerator = {
  name: 'weighted-disc-mosaic',
  displayName: 'Weighted Disc Mosaic',
  description:
    'Gap-filling packing of size-graded discs, each sized to half its nearest-neighbor distance so large discs claim open space and small ones nestle into the gaps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const discCount = getParam(options, paramDefs, 'discCount');
    const fillRatio = getParam(options, paramDefs, 'fillRatio');
    const outlineDarken = getParam(options, paramDefs, 'outlineDarken');

    const numDiscs = Math.max(20, Math.floor(discCount * granularity * granularity));

    // Scatter seeds; one rand() pair + one color rand() per disc (unconditional).
    const xs = new Float64Array(numDiscs);
    const ys = new Float64Array(numDiscs);
    const colorIdx = new Int32Array(numDiscs);
    for (let i = 0; i < numDiscs; i++) {
      xs[i] = rand() * width;
      ys[i] = rand() * height;
      colorIdx[i] = Math.floor(rand() * fgColors.length);
    }

    // Each disc's radius = half the nearest-neighbor distance × fillRatio, so
    // adjacent discs touch but do not overlap. The seed-grid makes the
    // nearest-neighbor query bounded by disc count, not width×height.
    const grid = buildSeedGrid(xs, ys, width, height);
    const nearest: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };
    const radii = new Float64Array(numDiscs);
    for (let i = 0; i < numDiscs; i++) {
      // Querying the seed's own location returns itself as nearest (dist1=0) and
      // its closest neighbor as second-nearest (dist2Sq).
      findTwoNearestSeeds(grid, xs[i], ys[i], nearest);
      const nnDist = Math.sqrt(nearest.dist2Sq);
      radii[i] = Math.max(0.75, (nnDist * 0.5) * fillRatio);
    }

    ctx.strokeStyle = darken(bg, outlineDarken);
    ctx.lineWidth = Math.max(0.5, 1 / granularity);

    // Largest discs first so smaller discs paint on top, nestling into gaps.
    const order = Array.from({ length: numDiscs }, (_, i) => i).sort((a, b) => radii[b] - radii[a]);
    for (const i of order) {
      ctx.beginPath();
      ctx.arc(xs[i], ys[i], radii[i], 0, Math.PI * 2);
      ctx.fillStyle = fgColors[colorIdx[i] % fgColors.length];
      ctx.fill();
      ctx.stroke();
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of crystal seed points per axis (before granularity). More = smaller,
  // denser shards.
  {
    type: 'slider',
    key: 'shardDensity',
    label: 'Shard Density',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  // How far each seed is jittered off its lattice cell — irregular, more
  // natural-looking facets at higher values.
  {
    type: 'slider',
    key: 'jitter',
    label: 'Facet Jitter',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.65,
  },
  // Width (as a fraction of cell size) of the bright glowing seam between
  // adjacent facets — the lit crystal edges.
  {
    type: 'slider',
    key: 'edgeGlow',
    label: 'Edge Glow',
    min: 0.02,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.16,
  },
  // B-type granularity — folds into the lattice scale so higher = larger shards.
  granularityParam(),
];

/**
 * Crystal Shard Glow — a faceted crystalline mosaic of glowing cosmic gems.
 *
 * A jittered point lattice partitions the canvas into Voronoi facets. Each facet
 * is flat-shaded from the shuffled fg palette, but the seam where two facets meet
 * (the gap between nearest and second-nearest seed) is brightened toward white
 * via `lighten`, producing lit crystal edges that read as glowing shard borders.
 * Sampled on a coarse cell grid bounded by width*height for cheap full coverage.
 */
// scheme-mode: semantic — facet fills + lit edges from fg palette over dark bg
export const crystalShardGlow: PatternGenerator = {
  name: 'crystal-shard-glow',
  displayName: 'Crystal Shard Glow',
  description: 'Faceted crystalline shards forming a cosmic gem cluster, each facet rimmed with a bright glowing seam where it meets its neighbors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const shardDensity = getParam(options, paramDefs, 'shardDensity');
    const jitter = getParam(options, paramDefs, 'jitter');
    const edgeGlow = getParam(options, paramDefs, 'edgeGlow');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const cellSize = (minDim / shardDensity) / granularity;

    // Build a jittered seed lattice (one point per cell, +2 ring of margin so
    // facets reach past every edge). Each seed carries a stable fg color index.
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;
    const seedX: number[] = [];
    const seedY: number[] = [];
    const seedColor: [number, number, number][] = [];
    const fgRgb = fgColors.map((c) => hexToRgb(c));
    // Pre-lighten each fg color for the glowing edge seam.
    const edgeRgb = fgColors.map((c) => hexToRgb(lighten(c, 0.7)));
    for (let row = -2; row < rows - 2; row++) {
      for (let col = -2; col < cols - 2; col++) {
        // Two rand() draws per seed, consumed unconditionally for PRNG stability.
        const jx = (rand() - 0.5) * jitter;
        const jy = (rand() - 0.5) * jitter;
        seedX.push((col + 0.5 + jx) * cellSize);
        seedY.push((row + 0.5 + jy) * cellSize);
        const ci = seedColor.length % fgRgb.length;
        seedColor.push(fgRgb[ci]);
      }
    }
    const seedCount = seedX.length;

    // Coarse sample grid — bounded by width*height.
    const sample = Math.max(2, Math.round(cellSize / 14));
    const sCols = Math.ceil(width / sample) + 1;
    const sRows = Math.ceil(height / sample) + 1;
    const edgeBand = edgeGlow * cellSize;

    for (let sr = 0; sr < sRows; sr++) {
      const py = sr * sample;
      for (let sc = 0; sc < sCols; sc++) {
        const px = sc * sample;
        // Nearest + second-nearest seed.
        let best = Infinity;
        let second = Infinity;
        let bestIdx = 0;
        for (let i = 0; i < seedCount; i++) {
          const dx = px - seedX[i];
          const dy = py - seedY[i];
          const d = dx * dx + dy * dy;
          if (d < best) {
            second = best;
            best = d;
            bestIdx = i;
          } else if (d < second) {
            second = d;
          }
        }
        // Edge metric: small when the two nearest seeds are nearly equidistant.
        const edge = Math.sqrt(second) - Math.sqrt(best);
        const base = seedColor[bestIdx];
        let r = base[0];
        let g = base[1];
        let b = base[2];
        if (edge < edgeBand) {
          // Glow toward the lit edge color as we approach the seam.
          const t = 1 - edge / edgeBand;
          const glow = t * t;
          const lit = edgeRgb[bestIdx % edgeRgb.length];
          r = base[0] + (lit[0] - base[0]) * glow;
          g = base[1] + (lit[1] - base[1]) * glow;
          b = base[2] + (lit[2] - base[2]) * glow;
        }
        ctx.fillStyle = `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
        ctx.fillRect(px, py, sample + 1, sample + 1);
      }
    }
  },
};

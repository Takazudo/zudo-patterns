import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Disc Rows',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'growth',
    label: 'Growth Range',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  granularityParam(),
];

/**
 * packing-bloom — a hex-staggered grid of packed discs whose radii swell and
 * shrink in a travelling wave, so the packing visibly "blooms" from one corner
 * to the other and back. Empty gaps open and close as discs grow into and out
 * of their cells.
 *
 * Motion: each disc radius = base · (1 + growth·sin(phase − k·diagonal)). The
 * spatial term k·diagonal makes the bloom sweep diagonally; phase loops a whole
 * number of cycles per 4s so t=0 ≡ t=4s. Grid layout is fixed (rand jitters
 * positions once, structurally).
 */
// scheme-mode: indexed — discs cycle through fgColors by row+col index
export const packingBloom: PatternGenerator = {
  name: 'packing-bloom',
  displayName: 'Packing Bloom',
  description: 'A hex-staggered field of packed discs whose radii swell and contract in a diagonal travelling wave, opening and closing gaps as the packing blooms across the canvas',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const growth = getParam(options, paramDefs, 'growth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the cell size: higher granularity = smaller, denser discs.
    const cell = (Math.min(width, height) / rows) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rowCount = Math.ceil(height / cell) + 4;
    const baseR = cell * 0.5;

    let ci = 0;
    for (let row = -2; row < rowCount; row++) {
      const offset = (row & 1) ? cell * 0.5 : 0;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + offset + cell * 0.5;
        const cy = row * cell + cell * 0.5;
        // Structural jitter so the field is not perfectly regular.
        const jx = (rand() - 0.5) * cell * 0.15;
        const jy = (rand() - 0.5) * cell * 0.15;
        const diag = (cx + cy) / (width + height);
        const r = baseR * (1 + growth * Math.sin(phase - diag * Math.PI * 2)) * 0.6;
        if (r <= 0.1) {
          ci++;
          continue;
        }
        ctx.fillStyle = palette[ci % palette.length];
        ctx.beginPath();
        ctx.arc(cx + jx, cy + jy, r, 0, Math.PI * 2);
        ctx.fill();
        ci++;
      }
    }
  },
};

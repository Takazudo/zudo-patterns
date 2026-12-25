import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'threadCount',
    label: 'Thread Count',
    min: 10,
    max: 56,
    step: 1,
    defaultValue: 30,
  },
  {
    // Probability a woven cell is overdyed with a contrasting heather fleck.
    type: 'slider',
    key: 'fleckDensity',
    label: 'Fleck Density',
    min: 0.02,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    // How strongly warp vs weft rows alternate tone (the speckled tweed ground).
    type: 'slider',
    key: 'heatherMix',
    label: 'Heather Mix',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
  },
  granularityParam(),
];

/**
 * Tweed fleck weave — a dense, heathered plain-weave ground built from two
 * close warp/weft tones that interlace cell-by-cell, then sprinkled with
 * scattered contrasting "neps" (the colored slubs that give Donegal tweed its
 * speckled, woolly look). The flecks are seeded per cell so density scales
 * cleanly with the slider while the ground stays a tight checkerboard interlace.
 */
// scheme-mode: semantic — bg + heathered two-tone ground with scattered fg flecks
export const tweedFleckWeave: PatternGenerator = {
  name: 'tweed-fleck-weave',
  displayName: 'Tweed Fleck Weave',
  description:
    'Heathered plain-weave tweed ground sprinkled with scattered contrasting Donegal-style color neps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const threadCount = Math.max(2, Math.round(getParam(options, paramDefs, 'threadCount')));
    const fleckDensity = getParam(options, paramDefs, 'fleckDensity');
    const heatherMix = getParam(options, paramDefs, 'heatherMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / threadCount / granularity;

    // Two close warp/weft tones for the heathered ground, plus a fleck pool.
    const warpColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const weftColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const fleckBase = Math.floor(rand() * fgColors.length);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;

        // Per-cell draws kept unconditional for PRNG stability.
        const groundJitter = rand();
        const fleckRoll = rand();
        const fleckPick = rand();

        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Plain weave interlace: warp on top where (col+row) is even, else weft.
        // heatherMix blends in occasional tone swaps so the ground reads speckled.
        const overUnder = (((col + row) % 2) + 2) % 2 === 0;
        let ground = overUnder ? warpColor : weftColor;
        if (groundJitter < heatherMix * 0.5) ground = overUnder ? weftColor : warpColor;
        ctx.fillStyle = ground;
        ctx.fillRect(x, y, cell, cell);

        // Scattered neps: small contrasting flecks at fleckDensity probability.
        if (fleckRoll < fleckDensity) {
          const idx = (fleckBase + 2 + Math.floor(fleckPick * fgColors.length)) % fgColors.length;
          ctx.fillStyle = fgColors[idx];
          const d = cell * 0.55;
          ctx.fillRect(x + (cell - d) / 2, y + (cell - d) / 2, d, d);
        }
      }
    }
  },
};

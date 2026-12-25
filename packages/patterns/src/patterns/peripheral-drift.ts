import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Number of micro-tiles across the shorter dimension.
  { type: 'slider', key: 'density', label: 'Tile Density', min: 8, max: 40, step: 1, defaultValue: 20 },
  // Probability a tile flips its luminance-step direction (illusion driver).
  { type: 'slider', key: 'flip', label: 'Flip Chance', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
];

/**
 * Peripheral-drift — Op-art micro-tiles each composed of an asymmetric
 * luminance staircase (dark → mid → light → mid). Alternating the step
 * direction between tiles produces the classic illusory motion in peripheral
 * vision.
 */
// scheme-mode: semantic — bg + 3-step luminance ramp colors from fg pool
export const peripheralDrift: PatternGenerator = {
  name: 'peripheral-drift',
  displayName: 'Peripheral Drift',
  description: 'Tiny light-to-dark tiles whose lopsided shading creates the peripheral-drift illusion — the surface seems to crawl and shimmer when you glance across it',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = Math.round(getParam(options, paramDefs, 'density'));
    const flip = getParam(options, paramDefs, 'flip');

    const cell = (Math.min(width, height) / density) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Three luminance-stepped colors from the fg pool — the asymmetric ramp.
    const base = Math.floor(rand() * fgColors.length);
    const c0 = fgColors[wrapIndex(base, fgColors.length)];
    const c1 = fgColors[wrapIndex(base + 1, fgColors.length)];
    const c2 = fgColors[wrapIndex(base + 2, fgColors.length)];

    // Each micro-tile is split into 4 sub-bars forming the staircase.
    const forward = [c0, c1, c2, c1];
    const backward = [c2, c1, c0, c1];
    const sub = cell / 4;

    // Center the tile lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        // Consume rand unconditionally per tile to keep PRNG stable.
        const r = rand();
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        // Checkerboard base direction, randomly flipped per the flip chance.
        let fwd = (row + col) % 2 === 0;
        if (r < flip) fwd = !fwd;
        const ramp = fwd ? forward : backward;
        for (let i = 0; i < 4; i++) {
          ctx.fillStyle = ramp[i];
          ctx.fillRect(x + i * sub, y, sub + 0.5, cell);
        }
      }
    }
  },
};

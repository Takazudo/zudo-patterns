import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 15,
  },
  {
    // Petal radius as a fraction of the cell. was 0.22.
    key: 'petalSize',
    label: 'Petal Size',
    type: 'slider',
    min: 0.1,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.22,
  },
  colorOffsetParam(),
];

/**
 * Kosho — the clove (chōji) dot-flower motif: a four-petal blossom of round dots
 * around a central dot, tiled on a grid with a half-offset interstitial blossom,
 * forming the dense scattered-clove ground used in kimono komon dyeing.
 */
// scheme-mode: semantic — bg fill + four-petal clove dots cycled from fg pool
export const kosho: PatternGenerator = {
  name: 'kosho',
  displayName: 'Kosho',
  description: 'The clove dot-flower — four round petal-dots around a center dot, tiled with half-offset interstitial blossoms into a dense scattered-clove komon ground.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const petalR = cell * getParam(options, paramDefs, 'petalSize');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const off = cell * 0.26; // petal distance from center

    const drawClove = (cx: number, cy: number, c1: string, c2: string): void => {
      // Four petals (N/E/S/W).
      ctx.fillStyle = c1;
      for (let k = 0; k < 4; k++) {
        const a = (Math.PI / 2) * k;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * off, cy + Math.sin(a) * off, petalR, 0, Math.PI * 2);
        ctx.fill();
      }
      // Center dot.
      ctx.fillStyle = c2;
      ctx.beginPath();
      ctx.arc(cx, cy, petalR * 0.7, 0, Math.PI * 2);
      ctx.fill();
    };

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const baseX = col * cell + ox;
        const baseY = row * cell + oy;
        const j = rand() * 0.001; // unconditional rand() for PRNG stability
        // Main blossom on the grid node.
        if (!(baseX < -cell || baseX > width + cell || baseY < -cell || baseY > height + cell)) {
          drawClove(baseX + j, baseY, pick(idx), pick(idx + 1));
        }
        // Interstitial blossom at the cell center (half-offset).
        const ix = baseX + cell / 2;
        const iy = baseY + cell / 2;
        if (!(ix < -cell || ix > width + cell || iy < -cell || iy > height + cell)) {
          drawClove(ix, iy, pick(idx + 2), pick(idx + 3));
        }
        idx++;
      }
    }
  },
};

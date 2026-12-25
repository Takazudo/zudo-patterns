import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 80,
    step: 1,
    defaultValue: 32,
  },
  {
    key: 'strandCount',
    label: 'Strands per Group',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'gap',
    label: 'Strand Gap',
    type: 'slider',
    min: 0,
    max: 4,
    step: 0.5,
    defaultValue: 1,
  },
  // [hardcoded-const] Per-cell color-swap probability was fixed at 0.5 (50/50 mix).
  // Exposed as a 0..1 slider so user can bias the strand color distribution.
  {
    key: 'colorMix',
    label: 'Color Mix',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — which pair of palette colors becomes the strand pair.
  colorOffsetParam(),
];

/**
 * Basketweave — groups of parallel strips interlaced over/under in a checkerboard
 * arrangement. Each cell is a bundle of N strands; adjacent cells rotate 90° and
 * draw on top to create the over/under weave illusion.
 * Distinct from weave-plain (single-thread fine checkerboard) and parquet (no interlace).
 */
// scheme-mode: semantic
export const basketweave: PatternGenerator = {
  name: 'basketweave',
  displayName: 'Basketweave',
  description: 'Over/under basket weave with grouped parallel strip bundles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const tileSize = getParam(options, paramDefs, 'tileSize');
    const strandCount = Math.max(2, Math.floor(getParam(options, paramDefs, 'strandCount')));
    const gap = Math.max(0, getParam(options, paramDefs, 'gap'));
    const colorMix = getParam(options, paramDefs, 'colorMix');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cellSize = Math.max(6, tileSize);
    const strandWidth = cellSize / strandCount;

    const color1 = fgColors[wrapIndex(colorOffset, fgColors.length)];
    const color2 = fgColors[wrapIndex(colorOffset + 1, fgColors.length)];

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    // Consume rand() unconditionally — pre-generate per-cell color choices
    const colorSeed: number[] = [];
    for (let i = 0; i < (cols + 2) * (rows + 2); i++) {
      colorSeed.push(rand());
    }

    // Draw horizontal bundles first (pass 1), then vertical bundles on top in alternating cells (pass 2)
    // This creates the over/under weave illusion via painter's algorithm

    // Pass 1: horizontal strands (all cells)
    for (let row = -2; row < rows; row++) {
      const cy = row * cellSize + oy;
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + ox;
        if (cx > width + cellSize || cy > height + cellSize) continue;

        const idx = (row + 2) * (cols + 2) + (col + 2);
        const useSwap = colorSeed[idx % colorSeed.length] > colorMix;
        const hColor = useSwap ? color2 : color1;

        // Draw horizontal strands for this cell
        for (let s = 0; s < strandCount; s++) {
          const sy = cy + s * strandWidth + gap / 2;
          ctx.fillStyle = hColor;
          ctx.fillRect(cx, sy, cellSize, strandWidth - gap);
        }
      }
    }

    // Pass 2: vertical strands (checkerboard — only cells where (row+col) is odd draw on top)
    for (let row = -2; row < rows; row++) {
      const cy = row * cellSize + oy;
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + ox;
        if (cx > width + cellSize || cy > height + cellSize) continue;
        if ((row + col) % 2 === 0) continue; // skip — horizontal stays on top

        const idx = (row + 2) * (cols + 2) + (col + 2);
        const useSwap = colorSeed[idx % colorSeed.length] > colorMix;
        const vColor = useSwap ? color1 : color2;

        // Draw vertical strands on top (over/under illusion)
        for (let s = 0; s < strandCount; s++) {
          const sx = cx + s * strandWidth + gap / 2;
          ctx.fillStyle = vColor;
          ctx.fillRect(sx, cy, strandWidth - gap, cellSize);
        }
      }
    }
  },
};

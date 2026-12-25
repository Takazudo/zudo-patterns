import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'coinScale',
    label: 'Coin Scale',
    type: 'slider',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  granularityParam(),
];

/**
 * Coin packing jitter. Three discrete coin sizes (large, medium, small) are
 * placed with rejection sampling: first large, then medium, then small.
 * Colors by size class. Creates a jammed multi-size pack.
 */
// scheme-mode: semantic
export const coinPacking: PatternGenerator = {
  name: 'coin-packing',
  displayName: 'Coin Packing Jitter',
  description: 'A tray of two or three coin sizes shaken into a loose jammed pack, big discs anchoring the layout while small ones wedge into the leftover hollows.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseScale = Math.max(3, getParam(options, paramDefs, 'coinScale') / granularity);

    // Consume rand unconditionally
    const jitterSeed = rand();

    // Three discrete coin sizes
    const radii = [baseScale, baseScale * 0.55, baseScale * 0.28];
    const colorIndices = [0, 2, 4]; // pick colors spread across the palette

    let placedCount = 0;

    // Spatial hash of placed coins as flat [cx, cy, r, …] runs per cell
    // (pgen#6624): two coins can only overlap when their centres are closer than
    // 2·radii[0], the cell size, so the 3×3 neighbouring cells hold every
    // coin a candidate can touch.
    const cellSize = radii[0] * 2;
    const gridCols = Math.max(1, Math.ceil(width / cellSize));
    const gridRows = Math.max(1, Math.ceil(height / cellSize));
    const grid: number[][] = Array.from({ length: gridCols * gridRows }, () => []);

    const overlaps = (cx: number, cy: number, r: number, gc: number, gr: number): boolean => {
      const rowEnd = Math.min(gridRows - 1, gr + 1);
      const colEnd = Math.min(gridCols - 1, gc + 1);
      for (let row = Math.max(0, gr - 1); row <= rowEnd; row++) {
        for (let col = Math.max(0, gc - 1); col <= colEnd; col++) {
          const cell = grid[row * gridCols + col];
          for (let i = 0; i < cell.length; i += 3) {
            const dx = cx - cell[i];
            const dy = cy - cell[i + 1];
            const reach = r + cell[i + 2];
            if (dx * dx + dy * dy < reach * reach) return true;
          }
        }
      }
      return false;
    };

    const totalIter = width * height;
    let iterCount = 0;
    // Coins never overlap and a size class shares one colour, so a class is
    // filled in short batched paths rather than one fill() per coin.
    const FILL_BATCH = 32;

    // Place coins from largest to smallest
    for (let sizeIdx = 0; sizeIdx < radii.length; sizeIdx++) {
      const r = radii[sizeIdx];
      const colorIdx = colorIndices[sizeIdx] % fgColors.length;
      ctx.fillStyle = fgColors[colorIdx];
      ctx.beginPath();
      let pending = 0;

      // Number of attempts for this size class
      const attempts = Math.ceil(totalIter / (radii.length * 3));
      let placed_this_size = 0;
      const maxForSize = Math.ceil((width * height) / (Math.PI * r * r * 4));

      for (let attempt = 0; attempt < attempts && iterCount < totalIter; attempt++) {
        iterCount++;
        // Use jitter to vary placement pattern
        const cx = rand() * width;
        const cy = rand() * height;

        if (cx - r < 0 || cx + r > width || cy - r < 0 || cy + r > height) continue;
        const gc = Math.min(gridCols - 1, Math.floor(cx / cellSize));
        const gr = Math.min(gridRows - 1, Math.floor(cy / cellSize));
        if (overlaps(cx, cy, r, gc, gr)) continue;

        grid[gr * gridCols + gc].push(cx, cy, r);
        placedCount++;
        placed_this_size++;

        ctx.moveTo(cx + r, cy);
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        if (++pending === FILL_BATCH) {
          ctx.fill();
          ctx.beginPath();
          pending = 0;
        }

        if (placed_this_size >= maxForSize) break;
      }
      if (pending > 0) ctx.fill();
    }

    // Ensure non-empty at 64x64: place at least one coin if none placed
    if (placedCount === 0) {
      const r = Math.min(baseScale, Math.min(width, height) / 4);
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, r, 0, Math.PI * 2);
      ctx.fillStyle = fgColors[0];
      ctx.fill();
    }

    // Suppress unused variable warning
    void jitterSeed;
  },
};

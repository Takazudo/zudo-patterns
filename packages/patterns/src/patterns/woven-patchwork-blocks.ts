import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blockCount',
    label: 'Block Count',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    // Sub-weave thread count drawn inside each patchwork block.
    type: 'slider',
    key: 'subThreads',
    label: 'Sub Threads',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    // Width of the seam/border between adjacent patchwork blocks.
    type: 'slider',
    key: 'seamWidth',
    label: 'Seam Width',
    min: 0,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.08,
  },
  granularityParam(),
];

/**
 * Woven patchwork — a quilt of square blocks, each block its own little checker
 * weave in a per-block color pair, separated by seam borders. Each cell's weave
 * orientation flips per block so neighbouring patches read as different scraps.
 */
// scheme-mode: semantic — bg + per-block woven checker patches from fg pool
export const wovenPatchworkBlocks: PatternGenerator = {
  name: 'woven-patchwork-blocks',
  displayName: 'Woven Patchwork Blocks',
  description: 'Quilt of square blocks, each a small woven checker in its own colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const blockCount = Math.max(1, Math.round(getParam(options, paramDefs, 'blockCount')));
    const subThreads = Math.max(2, Math.round(getParam(options, paramDefs, 'subThreads')));
    const seamWidth = getParam(options, paramDefs, 'seamWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const block = Math.max(width, height) / blockCount / granularity;
    const seam = block * seamWidth;

    const seamColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / block) + 4;
    const rows = Math.ceil(height / block) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, block);

    const sub = (block - seam) / subThreads;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * block + ox;
        const y = row * block + oy;
        if (x < -block || x > width + block || y < -block || y > height + block) continue;

        // Seam ground for the block.
        ctx.fillStyle = seamColor;
        ctx.fillRect(x, y, block, block);

        // Pick this block's two weave colors deterministically from its grid coords.
        const i1 = (((col * 3 + row * 5) % fgColors.length) + fgColors.length) % fgColors.length;
        const i2 = (((col * 7 + row * 2 + 3) % fgColors.length) + fgColors.length) % fgColors.length;
        const ca = fgColors[i1];
        const cb = fgColors[i2];
        // Flip the weave parity per block so adjacent patches differ.
        const parity = (col + row) % 2;

        const bx = x + seam / 2;
        const by = y + seam / 2;
        for (let sr = 0; sr < subThreads; sr++) {
          for (let sc = 0; sc < subThreads; sc++) {
            const over = (sc + sr + parity) % 2 === 0;
            ctx.fillStyle = over ? ca : cb;
            ctx.fillRect(bx + sc * sub, by + sr * sub, sub - 0.5, sub - 0.5);
          }
        }
      }
    }
  },
};

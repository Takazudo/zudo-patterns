import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 10,
    max: 80,
    step: 1,
    defaultValue: 40,
  },
  {
    key: 'stripCount',
    label: 'Strip Count',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  // [hardcoded-const] Per-block tone-swap threshold was fixed at 0.5 (50/50).
  // Exposed as a 0..1 slider to bias how many blocks use the swapped vs unswapped color pair.
  {
    key: 'toneSwapProb',
    label: 'Tone Swap',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — which two palette colors become the strip pair.
  colorOffsetParam(),
];

/**
 * Parquet floor — 90°-alternating square tile blocks, each block containing
 * parallel strips. Adjacent blocks in a checkerboard layout are rotated 90°.
 * Flat 2-tone, no over/under illusion, no noise/shadow.
 * Distinct from herringbone (45° angles) and wood-block (noise/shadow texture).
 */
// scheme-mode: semantic
export const parquet: PatternGenerator = {
  name: 'parquet',
  displayName: 'Parquet',
  description: '90°-alternating rectangular strip blocks — classic parquet floor pattern',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const tileSize = getParam(options, paramDefs, 'tileSize');
    const stripCount = Math.max(2, Math.floor(getParam(options, paramDefs, 'stripCount')));
    const toneSwapProb = getParam(options, paramDefs, 'toneSwapProb');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const blockSize = Math.max(8, tileSize);
    const stripWidth = blockSize / stripCount;

    const color1 = fgColors[wrapIndex(colorOffset, fgColors.length)];
    const color2 = fgColors[wrapIndex(colorOffset + 1, fgColors.length)];

    const cols = Math.ceil(width / blockSize) + 4;
    const rows = Math.ceil(height / blockSize) + 4;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, blockSize);

    // Consume rand() unconditionally — pre-generate block tint choices
    const tintChoice: number[] = [];
    for (let i = 0; i < (cols + 2) * (rows + 2); i++) {
      tintChoice.push(rand());
    }

    for (let row = -2; row < rows; row++) {
      const by = row * blockSize + oy;
      for (let col = -2; col < cols; col++) {
        const bx = col * blockSize + ox;

        if (bx > width + blockSize || by > height + blockSize) continue;

        // Checkerboard determines orientation: even = horizontal strips, odd = vertical
        const isHorizontal = (row + col) % 2 === 0;

        // Alternate 2-tone for the blocks themselves
        const idx = (row + 2) * (cols + 2) + (col + 2);
        const useSwap = tintChoice[idx % tintChoice.length] > toneSwapProb;
        const stripColorA = useSwap ? color2 : color1;
        const stripColorB = useSwap ? color1 : color2;

        for (let s = 0; s < stripCount; s++) {
          const stripColor = s % 2 === 0 ? stripColorA : stripColorB;
          ctx.fillStyle = stripColor;

          if (isHorizontal) {
            // Horizontal strips (parallel to X axis)
            ctx.fillRect(bx, by + s * stripWidth, blockSize, stripWidth);
          } else {
            // Vertical strips (parallel to Y axis), rotated 90°
            ctx.fillRect(bx + s * stripWidth, by, stripWidth, blockSize);
          }
        }
      }
    }
  },
};

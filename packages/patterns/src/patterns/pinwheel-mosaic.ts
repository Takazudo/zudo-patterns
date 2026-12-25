import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'blockSize',
    label: 'Block Size',
    type: 'slider',
    min: 24,
    max: 100,
    step: 1,
    defaultValue: 48,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales block size.
  granularityParam(),
  {
    key: 'grout',
    label: 'Grout Width',
    type: 'slider',
    min: 0,
    max: 5,
    step: 0.5,
    defaultValue: 1.5,
  },
  // seedRandomize: true — rotates fg palette start position per seed
  colorOffsetParam(),
];

/**
 * Pinwheel Mosaic — the classic "pinwheel" tile layout: each block cell holds a
 * central square surrounded by four congruent rectangles rotated 90° around it,
 * producing the rotational pinwheel pinwheel-of-rectangles paving motif.
 */
// scheme-mode: semantic — grout from darkened bg, rectangle tiles from fg pool
export const pinwheelMosaic: PatternGenerator = {
  name: 'pinwheel-mosaic',
  displayName: 'Pinwheel Mosaic',
  description: 'Pinwheel-arranged rectangle tiles around a center square',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const grout = getParam(options, paramDefs, 'grout');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = blockSize * granularity;
    ctx.fillStyle = darken(bg, 0.4);
    ctx.fillRect(0, 0, width, height);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    // Each cell splits into a center square (1/3) + four pinwheel rects (1/3 x 2/3).
    const u = cell / 3;
    const g = grout / 2;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const drawTile = (x: number, y: number, w: number, h: number, color: string) => {
      if (w <= 0 || h <= 0) return;
      ctx.fillStyle = color;
      ctx.fillRect(x + g, y + g, w - grout, h - grout);
      // bevel
      ctx.strokeStyle = withAlpha(lighten(color, 0.35), 0.4);
      ctx.lineWidth = 0.5;
      ctx.strokeRect(x + g, y + g, w - grout, h - grout);
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        // Color rotation seed per block (unconditional rand).
        const rot = Math.floor(rand() * fgColors.length);

        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const c0 = fgColors[(rot + colorOffset) % fgColors.length];
        const c1 = fgColors[(rot + colorOffset + 1) % fgColors.length];
        const c2 = fgColors[(rot + colorOffset + 2) % fgColors.length];

        // Center square
        drawTile(x + u, y + u, u, u, lighten(c0, 0.1));

        // Four pinwheel rectangles (2u x u) rotated around center.
        // Top: spans columns 0..2 along top edge
        drawTile(x, y, u * 2, u, c1);
        // Right: spans rows 0..2 along right edge
        drawTile(x + u * 2, y, u, u * 2, c2);
        // Bottom: spans columns 1..3 along bottom edge
        drawTile(x + u, y + u * 2, u * 2, u, c1);
        // Left: spans rows 1..3 along left edge
        drawTile(x, y + u, u, u * 2, c2);
      }
    }

    // Subtle directional sheen for ceramic depth.
    const sheen = ctx.createLinearGradient(0, 0, width, height);
    sheen.addColorStop(0, withAlpha(lighten(bg, 0.6), 0.05));
    sheen.addColorStop(1, withAlpha(darken(bg, 0.6), 0.05));
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, width, height);
  },
};

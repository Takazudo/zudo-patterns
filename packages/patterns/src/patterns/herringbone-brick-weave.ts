import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'brickRatio',
    label: 'Brick Aspect Ratio',
    min: 2,
    max: 5,
    step: 0.1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'groutWidth',
    label: 'Grout Width',
    min: 0,
    max: 5,
    step: 0.5,
    defaultValue: 1.5,
  },
];

/**
 * Herringbone brick weave — rectangular bricks laid at right angles in the
 * classic herringbone floor bond, each brick rotated 90° from its neighbour so
 * the ends nest into the sides. Per-brick tint reads as a parquet-brick floor.
 */
// scheme-mode: semantic — bg = grout, fgColors = brick tints
export const herringboneBrickWeave: PatternGenerator = {
  name: 'herringbone-brick-weave',
  displayName: 'Herringbone Brick Weave',
  description: 'Right-angled herringbone brick floor with grout joints',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const brickRatio = getParam(options, paramDefs, 'brickRatio');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');

    const brickShort = Math.max(6, Math.min(width, height) / 9 / granularity);
    const brickLong = brickShort * brickRatio;
    // The herringbone macro-cell tiles by (brickShort + brickLong) on both axes.
    const cell = brickShort + brickLong;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const cx = width / 2 - (Math.round(width / 2 / cell)) * cell;
    const cy = height / 2 - (Math.round(height / 2 / cell)) * cell;

    const g = groutWidth / 2;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + cx;
        const y0 = row * cell + cy;
        // Horizontal brick occupying the top-left of the macro-cell.
        const tintH = rand();
        const baseH = fgColors[Math.floor(tintH * fgColors.length) % fgColors.length];
        if (x0 <= width + cell && y0 <= height + cell) {
          ctx.fillStyle = darken(baseH, 0.85 + tintH * 0.25);
          ctx.fillRect(x0 + g, y0 + g, brickLong - groutWidth, brickShort - groutWidth);
        }
        // Vertical brick interlocking below-right of the horizontal one.
        const tintV = rand();
        const baseV = fgColors[(Math.floor(tintV * fgColors.length) + 2) % fgColors.length];
        const vx = x0 + brickLong;
        const vy = y0 + brickShort;
        if (vx <= width + cell && vy <= height + cell) {
          ctx.fillStyle = darken(baseV, 0.85 + tintV * 0.25);
          ctx.fillRect(vx + g, vy + g, brickShort - groutWidth, brickLong - groutWidth);
        }
      }
    }
  },
};

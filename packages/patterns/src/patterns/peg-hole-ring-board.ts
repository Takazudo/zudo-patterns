import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 18,
    max: 70,
    step: 1,
    defaultValue: 36,
  },
  {
    key: 'discRatio',
    label: 'Disc Size',
    type: 'slider',
    min: 0.28,
    max: 0.46,
    step: 0.01,
    defaultValue: 0.4,
  },
  {
    key: 'holeRatio',
    label: 'Hole Size',
    type: 'slider',
    min: 0.2,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.42,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Peg Hole Ring Board — a dense pegboard of flat ring washers. Each cell holds
 * a filled disc with a background-colored center hole punched out, forming an
 * annular washer ring.
 */
// scheme-mode: semantic — bg + washer discs from fg pool
export const pegHoleRingBoard: PatternGenerator = {
  name: 'peg-hole-ring-board',
  displayName: 'Peg Hole Ring Board',
  description: 'Dense pegboard of annular washer rings with punched center holes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const discRatio = getParam(options, paramDefs, 'discRatio');
    const holeRatio = getParam(options, paramDefs, 'holeRatio');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const radius = cell * discRatio;
    const hole = radius * holeRatio;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const offset = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;

        // Washer disc.
        ctx.fillStyle = fgColors[offset % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();

        // Punched center hole.
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(cx, cy, hole, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};

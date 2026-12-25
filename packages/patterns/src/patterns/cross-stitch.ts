import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'strokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.05,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.15,
  },
  {
    // X-arm half-length as a fraction of cell size — controls how wide the stitch arms are.
    key: 'armRatio',
    label: 'Arm Size',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.35,
    advanced: true,
  },
  colorOffsetParam(),
];

/**
 * Cross-stitch — a regular grid of X marks (diagonal cross stitches).
 * Each cell draws two diagonal lines forming an X, mimicking embroidery cross-stitch.
 */
// scheme-mode: semantic
export const crossStitch: PatternGenerator = {
  name: 'cross-stitch',
  displayName: 'Cross Stitch',
  description: 'Grid of X marks mimicking embroidery cross-stitch on fabric',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const g = getParam(options, paramDefs, 'granularity');
    const strokeFrac = getParam(options, paramDefs, 'strokeWidth');
    const armRatio = getParam(options, paramDefs, 'armRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // ~11 tiles across at g=1
    const cell = (Math.max(width, height) / 11) * g;
    const half = cell * armRatio;
    const strokeW = Math.max(1, cell * strokeFrac);

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    let colorIdx = colorOffset;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
        colorIdx++;

        // Diagonal /
        ctx.beginPath();
        ctx.moveTo(cx - half, cy + half);
        ctx.lineTo(cx + half, cy - half);
        ctx.stroke();

        // Diagonal \
        ctx.beginPath();
        ctx.moveTo(cx - half, cy - half);
        ctx.lineTo(cx + half, cy + half);
        ctx.stroke();
      }
    }
  },
};

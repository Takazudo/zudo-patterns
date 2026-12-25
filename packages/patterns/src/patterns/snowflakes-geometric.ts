import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'flakeSize',
    label: 'Flake Size',
    type: 'slider',
    min: 0.2,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.4,
  },
  {
    key: 'lineWeight',
    label: 'Line Weight',
    type: 'slider',
    min: 0.01,
    max: 0.1,
    step: 0.005,
    defaultValue: 0.04,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Stroke a 6-fold geometric snowflake centred at (cx, cy) with arm length
 * `len`. Each of the 6 radial arms carries two symmetric side-branches plus a
 * small terminal V — enough structure to read as a snowflake, kept geometric
 * (straight segments) so it stays crisp at tile scale.
 */
function snowflakePath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  len: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    // perpendicular unit vector for the side branches
    const px = -uy;
    const py = ux;
    const tipX = cx + ux * len;
    const tipY = cy + uy * len;

    // main spine
    ctx.moveTo(cx, cy);
    ctx.lineTo(tipX, tipY);

    // two pairs of side branches along the spine
    for (const [t, b] of [[0.45, 0.28], [0.72, 0.2]] as const) {
      const bx = cx + ux * len * t;
      const by = cy + uy * len * t;
      const bl = len * b;
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + (ux + px) * bl * 0.7071, by + (uy + py) * bl * 0.7071);
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + (ux - px) * bl * 0.7071, by + (uy - py) * bl * 0.7071);
    }

    // terminal V at the tip
    const tl = len * 0.16;
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - ux * tl + px * tl, tipY - uy * tl + py * tl);
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - ux * tl - px * tl, tipY - uy * tl - py * tl);
  }
}

// scheme-mode: semantic — bg + snowflake strokes from fg pool
export const snowflakesGeometric: PatternGenerator = {
  name: 'snowflakes-geometric',
  displayName: 'Snowflakes Geometric',
  description: 'Grid of 6-fold geometric line-art snowflakes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const flakeSizeRatio = getParam(options, paramDefs, 'flakeSize');
    const lineWeightRatio = getParam(options, paramDefs, 'lineWeight');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.min(width, height) / 5) * granularity;
    const len = cell * flakeSizeRatio;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, cell * lineWeightRatio);

    const cols = Math.ceil(width / cell) + 3;
    const rows = Math.ceil(height / cell) + 3;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // Per-row brick offset (cell/2) is added on top of the centered base origin.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let r = -2; r < rows; r++) {
      const offset = r % 2 === 0 ? 0 : cell / 2;
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2 + offset + ox;
        const cy = r * cell + cell / 2 + oy;
        if (cx < -len || cx > width + len || cy < -len || cy > height + len) continue;
        ctx.strokeStyle = fgColors[(r + c + colorOffset + fgColors.length * 2) % fgColors.length];
        snowflakePath(ctx, cx, cy, len);
        ctx.stroke();
      }
    }
  },
};

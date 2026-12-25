import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, colorOffsetParam, COLOR_OFFSET_OPTIONS } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'diamondSize',
    label: 'Diamond Size',
    type: 'slider',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'lineWidth',
    label: 'Cross-line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
  // rng-choice: base diamond color index (colA) — was rand() * fgColors.length
  colorOffsetParam({ key: 'colorOffset', label: 'Color Offset' }),
  {
    // Cross-line opacity — hardcoded at 0.85; default keeps today's look.
    key: 'lineOpacity',
    label: 'Line Opacity',
    type: 'slider',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.85,
    advanced: true,
  },
  {
    // rng-choice: cross-line color offset from colA (was rand() * (fgColors.length - 1) + 1).
    // Exposed as a select: offset 1..6 into the fg pool.
    key: 'lineColorOffset',
    label: 'Line Color Offset',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS.slice(1), // offsets 1..6
    defaultValue: 1,
    advanced: true,
  },
];

/**
 * Argyle — a DIAGONAL diamond lattice (45°-rotated grid) of two alternating
 * colors, overlaid with thin contrasting diagonal cross-lines running through
 * the diamond centers. Deliberately diagonal to read distinct from the
 * orthogonal tartan / houndstooth weaves.
 */
// scheme-mode: semantic — bg + alternating diamond fills and diagonal cross-lines from fg pool
export const argyle: PatternGenerator = {
  name: 'argyle',
  displayName: 'Argyle',
  description: 'Diagonal diamond lattice with thin contrasting cross-lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseSize = Math.max(width, height) / getParam(options, paramDefs, 'diamondSize');
    const dw = Math.max(6, baseSize / granularity); // diamond half-diagonal (width)
    const dh = dw; // square diamonds
    const lineW = Math.max(1, getParam(options, paramDefs, 'lineWidth') / granularity);
    const lineOpacity = getParam(options, paramDefs, 'lineOpacity');

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    // seeded color assignment for the two alternating diamond colors.
    // colorOffset is seed-randomized (rng-choice); colB is at a fixed half-pool offset.
    // lineColorOffset is also seed-randomized (rng-choice).
    const baseIdx = getParam(options, paramDefs, 'colorOffset');
    const lineOffsetVal = getParam(options, paramDefs, 'lineColorOffset');
    const colA = pick(baseIdx);
    const colB = pick(baseIdx + Math.max(1, Math.floor(fgColors.length / 2)));
    const lineCol = pick(baseIdx + Math.max(1, lineOffsetVal));

    // Diamond grid: a diamond is centered at every (col*dw, row*dh) where the
    // grid is offset on alternating rows to interlock corners.
    const cols = Math.ceil(width / dw) + 2;
    const rows = Math.ceil(height / dh) + 2;
    // Center the grid so granularity scales about the canvas center (not top-left).
    const canvasCx = width / 2;
    const canvasCy = height / 2;
    const gridOx = canvasCx - Math.round(canvasCx / (dw * 2)) * (dw * 2);
    const gridOy = canvasCy - Math.round(canvasCy / dh) * dh;

    for (let r = -1; r < rows; r++) {
      for (let c = -1; c < cols; c++) {
        const offset = (r % 2 === 0) ? 0 : dw;
        const cx = c * (dw * 2) + offset + gridOx;
        const cy = r * dh + gridOy;
        // checker color pick keyed to grid coords (independent of palette length)
        ctx.fillStyle = (c + r) % 2 === 0 ? colA : colB;
        ctx.beginPath();
        ctx.moveTo(cx, cy - dh);
        ctx.lineTo(cx + dw, cy);
        ctx.lineTo(cx, cy + dh);
        ctx.lineTo(cx - dw, cy);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Thin diagonal cross-lines (both diagonals) over the lattice.
    ctx.strokeStyle = withAlpha(lineCol, lineOpacity);
    ctx.lineWidth = lineW;
    ctx.beginPath();
    const span = width + height;
    const step = dw; // one line per diamond half-diagonal
    // lines with slope +1 (down-right): y = x + b
    for (let b = -height; b <= span; b += step) {
      ctx.moveTo(0, b);
      ctx.lineTo(width, b + width);
    }
    // lines with slope -1 (down-left): y = -x + b
    for (let b = 0; b <= span; b += step) {
      ctx.moveTo(0, b);
      ctx.lineTo(width, b - width);
    }
    ctx.stroke();
  },
};

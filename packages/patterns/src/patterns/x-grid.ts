import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'strokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.05,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.12,
  },
  {
    // Seed-picks which shuffled fg color paints all X marks — the seed
    // effectively selects one of the 7 fg palette colors.
    key: 'fgColorIndex',
    label: 'Color',
    type: 'select',
    options: [
      { value: 0, label: '1' },
      { value: 1, label: '2' },
      { value: 2, label: '3' },
      { value: 3, label: '4' },
      { value: 4, label: '5' },
      { value: 5, label: '6' },
      { value: 6, label: '7' },
    ],
    defaultValue: 0,
  },
  {
    // X arm half-length as a fraction of cell size — controls the gap between marks.
    key: 'armLength',
    label: 'Arm Length',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.3,
    advanced: true,
  },
];

/**
 * X-grid — a regular grid of diagonal X (multiplication) marks.
 * Each cell draws two diagonal lines (45°) forming a clean ×, distinct from
 * cross-stitch in that cells use a single foreground color with visible gaps.
 */
// scheme-mode: semantic
export const xGrid: PatternGenerator = {
  name: 'x-grid',
  displayName: 'X Grid',
  description: 'Regular grid of diagonal X marks with clean spacing between cells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const g = getParam(options, paramDefs, 'granularity');
    const strokeFrac = getParam(options, paramDefs, 'strokeWidth');
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const armLengthFrac = getParam(options, paramDefs, 'armLength');

    // ~13 tiles across at g=1; gap between tiles is visible (different from cross-stitch)
    const cell = (Math.max(width, height) / 13) * g;
    // Arms are shorter than the full cell — leaves a clear gap at cell boundaries
    const half = cell * armLengthFrac;
    const strokeW = Math.max(1, cell * strokeFrac);

    // Single color for all marks, picked from the seed-shuffled fg palette
    const color = fgColors[wrapIndex(fgColorIndex, fgColors.length)];
    ctx.strokeStyle = color;
    ctx.lineWidth = strokeW;
    ctx.lineCap = 'square';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        // \ diagonal
        ctx.beginPath();
        ctx.moveTo(cx - half, cy - half);
        ctx.lineTo(cx + half, cy + half);
        ctx.stroke();

        // / diagonal
        ctx.beginPath();
        ctx.moveTo(cx + half, cy - half);
        ctx.lineTo(cx - half, cy + half);
        ctx.stroke();
      }
    }
  },
};

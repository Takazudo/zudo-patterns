import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Diamond Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 80,
    step: 1,
    defaultValue: 32,
  },
  {
    key: 'aspectRatio',
    label: 'Aspect Ratio',
    type: 'slider',
    min: 0.5,
    max: 2.0,
    step: 0.05,
    defaultValue: 1.0,
  },
  {
    // Foreground always uses fgColors[0]; this select exposes the implicit seed pick.
    key: 'fgColorIndex',
    label: 'Diamond Color',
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
    advanced: true,
  },
];

/**
 * Harlequin — diamond (rotated 45°) check pattern.
 * Classic diamond argyle-style layout using background and one foreground color.
 */
// scheme-mode: minimal-2
export const harlequin: PatternGenerator = {
  name: 'harlequin',
  displayName: 'Harlequin',
  description: 'Rotated diamond check — classic harlequin/argyle layout',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const aspect = getParam(options, paramDefs, 'aspectRatio');
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    // Diamond dimensions: half-width and half-height
    const hw = cellSize;            // half-width of diamond
    const hh = cellSize * aspect;   // half-height of diamond

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // Center the base diamond lattice (stepX=2*hw, stepY=hh). The per-row half-cell offset
    // is unchanged; only the base origin shifts.
    const { ox, oy } = centeredGridOrigin(width, height, hw * 2);
    const { oy: oyH } = centeredGridOrigin(width, height, hh);

    // The grid is offset by hw horizontally and hh vertically between rows
    const cols = Math.ceil(width / (hw * 2)) + 4;
    const rows = Math.ceil(height / (hh * 2)) + 4;

    ctx.fillStyle = fg;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Only fill every other tile (checkerboard of diamonds)
        if ((row + col) % 2 !== 0) continue;

        const cx = col * hw * 2 + ox + (row % 2 === 0 ? 0 : hw);
        const cy = row * hh + oyH;

        ctx.beginPath();
        ctx.moveTo(cx, cy - hh);
        ctx.lineTo(cx + hw, cy);
        ctx.lineTo(cx, cy + hh);
        ctx.lineTo(cx - hw, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

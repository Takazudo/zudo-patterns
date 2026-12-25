import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 26,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'nesting',
    label: 'Nesting',
    type: 'slider',
    min: 0,
    max: 1,
    step: 1,
    defaultValue: 1,
  },
  {
    // Palette rotation offset for hex color cycling, drawn once per seed (kikko.ts:50).
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: [
      { value: 0, label: '0' },
      { value: 1, label: '1' },
      { value: 2, label: '2' },
      { value: 3, label: '3' },
      { value: 4, label: '4' },
      { value: 5, label: '5' },
      { value: 6, label: '6' },
    ],
    defaultValue: 0,
    advanced: true,
  },
  {
    // Nested inner hex scale factor relative to the outer hex. Hardcoded at 0.55 (kikko.ts:87).
    key: 'innerHexScale',
    label: 'Inner Hex Scale',
    type: 'slider',
    min: 0.2,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.55,
    advanced: true,
  },
  {
    // Hex circumradius ratio relative to base cell size. Hardcoded at 0.62 (kikko.ts:47).
    key: 'hexRadiusRatio',
    label: 'Hex Radius Ratio',
    type: 'slider',
    min: 0.3,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.62,
    advanced: true,
  },
];

/**
 * Kikko (tortoiseshell) — a flat-top hexagonal tessellation. Each hex is filled
 * with a cycled fg color and optionally nested with a smaller concentric hex
 * (hex-in-hex) for the tri-color tortoiseshell look.
 */
// scheme-mode: semantic — bg fill + per-hex fill colors cycled from fg pool, nested hex uses a darker tone
export const kikko: PatternGenerator = {
  name: 'kikko',
  displayName: 'Kikko',
  description: 'Tortoiseshell hexagonal tessellation with optional nested hex-in-hex',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const hexRadiusRatio = getParam(options, paramDefs, 'hexRadiusRatio');
    const r = baseCell * hexRadiusRatio; // flat-top hex circumradius
    const nesting = getParam(options, paramDefs, 'nesting') > 0;
    const innerHexScale = getParam(options, paramDefs, 'innerHexScale');

    // Palette rotation offset — seed-randomized via select param (replaces direct rand() draw).
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    // Flat-top hex grid spacing.
    const colW = r * 1.5;
    const rowH = r * Math.sqrt(3);

    // Anchor the flat-top hex lattice about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". X-pitch (colW) ≠ Y-pitch (rowH) → per-axis call. The
    // per-column half-row interlace offset is preserved on top of the centered origin
    // (never doubled). At granularity=1 (default cellSize) the offsets vanish.
    const { ox } = centeredGridOrigin(width, height, colW);
    const { oy } = centeredGridOrigin(width, height, rowH);

    const cols = Math.ceil(width / colW) + 2;
    const rows = Math.ceil(height / rowH) + 2;

    const strokeColor = darken(bg, 0.7);
    ctx.lineWidth = Math.max(0.5, r * 0.05);
    ctx.lineJoin = 'round';

    const drawHex = (cx: number, cy: number, rad: number, fill: string): void => {
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI / 3) * k; // flat-top: first vertex at angle 0
        const x = cx + rad * Math.cos(a);
        const y = cy + rad * Math.sin(a);
        if (k === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = strokeColor;
      ctx.stroke();
    };

    let idx = 0;
    for (let col = -1; col < cols; col++) {
      for (let row = -1; row < rows; row++) {
        const cx = col * colW + ox;
        const cy = row * rowH + (col % 2 === 0 ? 0 : rowH / 2) + oy;
        drawHex(cx, cy, r, pick(idx));
        if (nesting) {
          drawHex(cx, cy, r * innerHexScale, pick(idx + 1));
        }
        idx++;
      }
    }
  },
};

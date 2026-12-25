import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of zigzag rows down the canvas at granularity 1.
  { type: 'slider', key: 'rowCount', label: 'Row Count', min: 4, max: 22, step: 1, defaultValue: 11 },
  // Teeth per zigzag period.
  { type: 'slider', key: 'teeth', label: 'Teeth', min: 4, max: 24, step: 1, defaultValue: 11 },
  // Stroke width of the lattice lines in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 6, step: 0.5, defaultValue: 2 },
  // Granularity scales the lattice cell (tiling).
  granularityParam({ label: 'Lattice Size' }),
];

/**
 * Zigzag Lattice Net — two interlocking zigzag line families (one phase-flipped)
 * crossing to form a diamond lattice net of chevron strokes.
 */
// scheme-mode: minimal-2 — two fg zigzag families over open bg
export const zigzagLatticeNet: PatternGenerator = {
  name: 'zigzag-lattice-net',
  displayName: 'Zigzag Lattice Net',
  description: 'Two interlocking zigzag line families forming a diamond lattice net',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const teeth = Math.round(getParam(options, paramDefs, 'teeth'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pickA = Math.floor(rand() * fgColors.length);
    const pickB = Math.floor(rand() * fgColors.length);
    const colorA = fgColors[pickA % fgColors.length];
    const colorB = fgColors[(pickB + 3) % fgColors.length];

    const rowH = (Math.max(width, height) / rowCount) * granularity;
    const toothW = rowH * (10 / teeth);
    const { ox, oy } = centeredGridOrigin(width, height, rowH);

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / toothW) + 4;

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'miter';

    const drawFamily = (color: string, flip: number) => {
      ctx.strokeStyle = color;
      for (let row = -2; row < rows; row++) {
        const y = row * rowH + oy;
        ctx.beginPath();
        ctx.moveTo(-2 * toothW + ox, y + (flip ? rowH * 0.1 : rowH * 0.5));
        for (let col = -2; col < cols; col++) {
          const x = col * toothW + ox;
          ctx.lineTo(x + toothW * 0.5, y + (flip ? rowH * 0.5 : rowH * 0.1));
          ctx.lineTo(x + toothW, y + (flip ? rowH * 0.1 : rowH * 0.5));
        }
        ctx.stroke();
      }
    };

    drawFamily(colorA, 0);
    drawFamily(colorB, 1);
  },
};

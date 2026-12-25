import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    // Waist-pinch of the counterweight (fundo) hourglass shape. was 0.45.
    key: 'waist',
    label: 'Waist',
    type: 'slider',
    min: 0.2,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.45,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  colorOffsetParam(),
];

/**
 * Fundo-tsunagi — the linked counterweight motif: rows of fundō (scale-weight)
 * shapes — concave-sided hourglass lozenges — joined corner-to-corner into a
 * continuous chain, brick-offset so the weights interlock across the field.
 */
// scheme-mode: semantic — bg fill + linked counterweight lozenges cycled from fg pool
export const fundoTsunagi: PatternGenerator = {
  name: 'fundo-tsunagi',
  displayName: 'Fundo Tsunagi',
  description: 'The linked-counterweight motif — concave-sided fundō hourglass lozenges joined corner-to-corner into a continuous interlocking chain.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const waist = getParam(options, paramDefs, 'waist');
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.04);
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const hw = cell * 0.42; // half width
    const hh = cell * 0.46; // half height
    const wx = hw * waist; // waist half-width

    ctx.lineWidth = lw;
    ctx.lineJoin = 'round';

    // Draw a single fundo (hourglass with concave sides) centered at (cx,cy).
    const drawFundo = (cx: number, cy: number, c: string): void => {
      ctx.strokeStyle = c;
      ctx.beginPath();
      ctx.moveTo(cx - hw, cy - hh); // top-left
      ctx.quadraticCurveTo(cx - wx * 0.4, cy, cx - hw, cy + hh); // left concave -> bottom-left
      ctx.lineTo(cx + hw, cy + hh); // bottom edge
      ctx.quadraticCurveTo(cx + wx * 0.4, cy, cx + hw, cy - hh); // right concave -> top-right
      ctx.closePath();
      ctx.stroke();
    };

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        const j = rand() * 0.001; // unconditional rand() for PRNG stability
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          idx++;
          continue;
        }
        drawFundo(cx + j, cy, pick(idx));
        idx++;
      }
    }
  },
};

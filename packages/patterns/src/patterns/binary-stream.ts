import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'columns', label: 'Columns', min: 8, max: 48, step: 1, defaultValue: 20 },
  { type: 'slider', key: 'oneRatio', label: 'One Ratio', min: 0.2, max: 0.8, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'cellInset', label: 'Cell Inset', min: 0.05, max: 0.3, step: 0.01, defaultValue: 0.16 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Binary stream — rows of binary digits rendered as blocks: a "1" is a filled
 * square, a "0" is a hollow (outlined) square. Each cell's bit is a seeded draw,
 * giving rows of streaming binary data. Granularity sizes the cell.
 */
// scheme-mode: semantic — bg as void; filled + outlined bits from fg pool
export const binaryStream: PatternGenerator = {
  name: 'binary-stream',
  displayName: 'Binary Stream',
  description: 'Rows of 0/1 binary blocks — filled vs hollow squares',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const columns = Math.max(4, Math.round(getParam(options, paramDefs, 'columns')));
    const oneRatio = getParam(options, paramDefs, 'oneRatio');
    const cellInset = getParam(options, paramDefs, 'cellInset');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (width / columns) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const oneColor = fgColors[colorOffset % fgColors.length];
    const zeroColor = fgColors[(colorOffset + 1) % fgColors.length];
    const inset = cell * cellInset;
    const stroke = Math.max(1, cell * 0.1);

    // Anchor grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const onCanvas = x >= -cell && x <= width + cell && y >= -cell && y <= height + cell;
        const isOne = rand() < oneRatio;
        if (!onCanvas) continue;

        const bx = x + inset;
        const by = y + inset;
        const bw = cell - inset * 2;
        if (bw <= 0) continue;

        if (isOne) {
          ctx.fillStyle = oneColor;
          ctx.fillRect(bx, by, bw, bw);
        } else {
          ctx.strokeStyle = zeroColor;
          ctx.lineWidth = stroke;
          ctx.strokeRect(bx + stroke / 2, by + stroke / 2, bw - stroke, bw - stroke);
        }
      }
    }
  },
};

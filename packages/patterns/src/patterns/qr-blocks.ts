import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'moduleCount', label: 'Module Count', min: 12, max: 48, step: 2, defaultValue: 24 },
  { type: 'slider', key: 'fillRatio', label: 'Fill Ratio', min: 0.3, max: 0.7, step: 0.02, defaultValue: 0.5 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * QR blocks — a QR-code-like field of randomly filled square modules with three
 * finder squares (the corner registration marks). The module grid is sized by
 * granularity. Each module's filled/empty state comes from a seeded draw.
 */
// scheme-mode: semantic — bg as quiet zone, one fg color fills the modules
export const qrBlocks: PatternGenerator = {
  name: 'qr-blocks',
  displayName: 'QR Blocks',
  description: 'QR-code-like random module blocks with finder squares',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const moduleCount = Math.max(8, Math.round(getParam(options, paramDefs, 'moduleCount')));
    const fillRatio = getParam(options, paramDefs, 'fillRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.min(width, height) / moduleCount) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const dataColor = fgColors[colorOffset % fgColors.length];

    // Finder square footprint: 7x7 module blocks placed at top-left, top-right,
    // bottom-left of every "code tile" of moduleCount modules.
    const tile = Math.max(8, Math.round(moduleCount));
    const isFinder = (c: number, r: number): boolean => {
      const lc = ((c % tile) + tile) % tile;
      const lr = ((r % tile) + tile) % tile;
      const inBox = (bc: number, br: number) =>
        lc >= bc && lc < bc + 7 && lr >= br && lr < br + 7;
      return inBox(0, 0) || inBox(tile - 7, 0) || inBox(0, tile - 7);
    };
    const finderFilled = (c: number, r: number): boolean => {
      const lc = (((c % tile) + tile) % tile) % tile;
      const lr = (((r % tile) + tile) % tile) % tile;
      const local = (bc: number, br: number): boolean => {
        const x = lc - bc;
        const y = lr - br;
        if (x < 0 || x > 6 || y < 0 || y > 6) return false;
        // Filled ring outer + center 3x3.
        const ring = x === 0 || x === 6 || y === 0 || y === 6;
        const center = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        return ring || center;
      };
      return local(0, 0) || local(tile - 7, 0) || local(0, tile - 7);
    };

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const onCanvas = x >= -cell && x <= width + cell && y >= -cell && y <= height + cell;
        const draw = rand() < fillRatio;
        if (!onCanvas) continue;

        let fill: boolean;
        if (isFinder(col, row)) {
          fill = finderFilled(col, row);
        } else {
          fill = draw;
        }
        if (fill) {
          ctx.fillStyle = dataColor;
          ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
  },
};

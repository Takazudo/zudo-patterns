import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'unitWidth',
    label: 'Unit Width',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'density',
    label: 'Bar Density',
    min: 0.2,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Barcode Scan Lines — irregular vertical bars of varying widths, like a UPC
 * barcode. Each module is randomly inked or skipped over a quiet ground.
 */
// scheme-mode: minimal-2 — bg quiet zone + single bar color from fg pool
export const barcodeScanLines: PatternGenerator = {
  name: 'barcode-scan-lines',
  displayName: 'Barcode Scan Lines',
  description: 'Irregular vertical barcode-like bars of varying widths',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const unitWidth = getParam(options, paramDefs, 'unitWidth') / granularity;
    const density = getParam(options, paramDefs, 'density');
    const pick = Math.floor(rand() * fgColors.length);
    const barColor = fgColors[wrapIndex(pick, fgColors.length)];

    const cols = Math.ceil(width / unitWidth) + 4;
    let drewAny = false;
    for (let i = -2; i < cols; i++) {
      // Each module: random width multiplier and random ink decision.
      const widthMul = 1 + Math.floor(rand() * 3);
      const inked = rand() < density;
      const x = i * unitWidth;
      if (inked) {
        ctx.fillStyle = barColor;
        ctx.fillRect(x, 0, unitWidth * widthMul, height);
        drewAny = true;
      }
    }
    // Guarantee non-empty render even if density randomly skipped everything.
    if (!drewAny) {
      ctx.fillStyle = barColor;
      ctx.fillRect(0, 0, Math.max(1, unitWidth), height);
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'dashRatio',
    label: 'Dash Ratio',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.4,
  },
  {
    // Glyph thickness as a fraction of row height (hardcoded-const was 0.45).
    type: 'slider',
    key: 'glyphThickness',
    label: 'Glyph Thickness',
    min: 0.15,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.45,
  },
  colorOffsetParam(),
];

/**
 * Morse Code Lines — rows of dots and dashes resembling morse code, with
 * varying glyph lengths. Each row cycles through a palette color and is laid
 * out as a stream of short dots and long dashes separated by gaps.
 */
// scheme-mode: semantic
export const morseCodeLines: PatternGenerator = {
  name: 'morse-code-lines',
  displayName: 'Morse Code Lines',
  description: 'Rows of dots and dashes resembling morse code',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const dashRatio = getParam(options, paramDefs, 'dashRatio');
    const glyphThicknessRatio = getParam(options, paramDefs, 'glyphThickness');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rowHeight = 22 / g;
    const unit = 8 / g; // base "dot" length
    const glyphThickness = Math.max(2, rowHeight * glyphThicknessRatio);

    const rowCount = Math.ceil(height / rowHeight) + 4;

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowHeight);

    for (let row = -2; row < rowCount; row++) {
      const idx = wrapIndex(row + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      const cy = row * rowHeight + oy + (rowHeight - glyphThickness) / 2;

      const phase = rand() * unit * 6;
      let x = -phase - unit;
      while (x < width + unit) {
        const isDash = rand() < dashRatio;
        const glyphLen = isDash ? unit * (2.5 + rand() * 2) : unit * (0.8 + rand() * 0.4);
        const gap = unit * (0.8 + rand() * 1.5);
        ctx.fillRect(x, cy, glyphLen, glyphThickness);
        x += glyphLen + gap;
      }
    }
  },
};

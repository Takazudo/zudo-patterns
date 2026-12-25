import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of ribbon stripes stacked down the canvas at granularity 1.
  { type: 'slider', key: 'ribbonCount', label: 'Ribbon Count', min: 3, max: 16, step: 1, defaultValue: 7 },
  // Horizontal teeth per zigzag period.
  { type: 'slider', key: 'teeth', label: 'Teeth', min: 4, max: 24, step: 1, defaultValue: 10 },
  // Granularity scales the ribbon height (tiling).
  granularityParam({ label: 'Ribbon Height' }),
];

/**
 * Zigzag Ribbon Stripes — thick solid zigzag ribbons stacked vertically, each a
 * filled band that snakes left-to-right, giving a woven-ribbon chevron look.
 */
// scheme-mode: semantic — bg + per-ribbon fg fill
export const zigzagRibbonStripes: PatternGenerator = {
  name: 'zigzag-ribbon-stripes',
  displayName: 'Zigzag Ribbon Stripes',
  description: 'Thick solid zigzag ribbons stacked into chevron stripes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ribbonCount = Math.round(getParam(options, paramDefs, 'ribbonCount'));
    const teeth = Math.round(getParam(options, paramDefs, 'teeth'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const ribbonH = (Math.max(width, height) / ribbonCount) * granularity;
    const toothW = ribbonH * (8 / teeth);
    const { ox, oy } = centeredGridOrigin(width, height, ribbonH);

    const rows = Math.ceil(height / ribbonH) + 4;
    const cols = Math.ceil(width / toothW) + 4;

    const amp = ribbonH * 0.32;
    const thick = ribbonH * 0.42;

    for (let row = -2; row < rows; row++) {
      const yMid = row * ribbonH + oy + ribbonH * 0.5;
      ctx.fillStyle = fgColors[(pick + row + 1000) % fgColors.length];
      ctx.beginPath();
      // top edge of ribbon
      ctx.moveTo(-2 * toothW + ox, yMid - amp);
      for (let col = -2; col < cols; col++) {
        const x = col * toothW + ox;
        ctx.lineTo(x + toothW * 0.5, yMid + amp);
        ctx.lineTo(x + toothW, yMid - amp);
      }
      // bottom edge back (offset by thickness)
      for (let col = cols - 1; col >= -2; col--) {
        const x = col * toothW + ox;
        ctx.lineTo(x + toothW, yMid - amp + thick);
        ctx.lineTo(x + toothW * 0.5, yMid + amp + thick);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};

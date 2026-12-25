import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of zigzag line bands stacked down the canvas at granularity 1.
  { type: 'slider', key: 'bandCount', label: 'Band Count', min: 4, max: 24, step: 1, defaultValue: 12 },
  // Horizontal teeth per zigzag period (smaller = stretched, larger = tight).
  { type: 'slider', key: 'teeth', label: 'Teeth', min: 4, max: 30, step: 1, defaultValue: 12 },
  // Stroke width of each zigzag line in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 8, step: 0.5, defaultValue: 2.5 },
  // Granularity scales the band height (tiling).
  granularityParam({ label: 'Band Height' }),
];

/**
 * Zigzag Line Bands — horizontal bands of thin zigzag lines, each band a
 * single-color sawtooth wave, evoking layered op-art line work.
 */
// scheme-mode: semantic — bg + per-band fgColors
export const zigzagLineBands: PatternGenerator = {
  name: 'zigzag-line-bands',
  displayName: 'Zigzag Line Bands',
  description: 'Stacked horizontal bands of thin zigzag lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const teeth = Math.round(getParam(options, paramDefs, 'teeth'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const bandH = (Math.max(width, height) / bandCount) * granularity;
    const toothW = bandH * (12 / teeth);
    const { ox, oy } = centeredGridOrigin(width, height, bandH);

    const rows = Math.ceil(height / bandH) + 4;
    const cols = Math.ceil(width / toothW) + 4;

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'miter';

    for (let row = -2; row < rows; row++) {
      const y = row * bandH + oy;
      ctx.strokeStyle = fgColors[(pick + row + 1000) % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(-2 * toothW + ox, y + bandH * 0.5);
      for (let col = -2; col < cols; col++) {
        const x = col * toothW + ox;
        ctx.lineTo(x + toothW * 0.5, y + bandH * 0.15);
        ctx.lineTo(x + toothW, y + bandH * 0.5);
      }
      ctx.stroke();
    }
  },
};

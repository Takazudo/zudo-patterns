import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of horizontal bands stacked down the canvas at granularity 1.
  { type: 'slider', key: 'bandCount', label: 'Band Count', min: 3, max: 16, step: 1, defaultValue: 8 },
  // Teeth per band (saw frequency).
  { type: 'slider', key: 'teeth', label: 'Teeth', min: 4, max: 30, step: 1, defaultValue: 14 },
  // Granularity scales the band height (tiling).
  granularityParam({ label: 'Band Height' }),
];

/**
 * Sawtooth Edge Bands — solid color bands whose lower edge is a one-sided
 * sawtooth ramp (asymmetric chevron), giving a torn-paper / blade-edge look.
 */
// scheme-mode: semantic — bg + per-band fg fill
export const sawtoothEdgeBands: PatternGenerator = {
  name: 'sawtooth-edge-bands',
  displayName: 'Sawtooth Edge Bands',
  description: 'Solid bands with a one-sided sawtooth ramp edge',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const teeth = Math.round(getParam(options, paramDefs, 'teeth'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const bandH = (Math.max(width, height) / bandCount) * granularity;
    const toothW = bandH * (10 / teeth);
    const { ox, oy } = centeredGridOrigin(width, height, bandH);

    const rows = Math.ceil(height / bandH) + 4;
    const cols = Math.ceil(width / toothW) + 4;

    const amp = bandH * 0.5;

    for (let row = -2; row < rows; row++) {
      const yTop = row * bandH + oy;
      ctx.fillStyle = fgColors[(pick + row + 1000) % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(-2 * toothW + ox, yTop);
      for (let col = -2; col < cols; col++) {
        const x = col * toothW + ox;
        // ramp down then vertical drop = sawtooth lower edge
        ctx.lineTo(x, yTop + bandH * 0.25);
        ctx.lineTo(x + toothW, yTop + bandH * 0.25 + amp);
        ctx.lineTo(x + toothW, yTop + bandH * 0.25);
      }
      ctx.lineTo(cols * toothW + ox, yTop);
      ctx.closePath();
      ctx.fill();
    }
  },
};

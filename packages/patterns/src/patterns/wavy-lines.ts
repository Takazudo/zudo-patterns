import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales wavelength + vertical spacing together.
  granularityParam(),
  // [rng-choice] Palette rotation offset deciding which fg color starts the row cycle.
  colorOffsetParam(),
  {
    // [hardcoded-const] Amplitude as fraction of line spacing (was 0.45).
    key: 'amplitudeRatio',
    label: 'Wave Amplitude',
    type: 'slider',
    min: 0.05,
    max: 1.0,
    step: 0.01,
    defaultValue: 0.45,
  },
  {
    // [hardcoded-const] Stroke width as fraction of line spacing (was 0.22).
    key: 'strokeRatio',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.05,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.22,
    advanced: true,
  },
];

const BASE_WAVELENGTH = 60;
const BASE_SPACING = 18;

/**
 * Wavy Lines — even, regular, FLAT geometric sine strokes stacked vertically.
 * Every line is the same amplitude/wavelength sine, evenly spaced. Deliberately
 * NOT concentric ripples (hamon) and NOT painterly waves (nami) — pure
 * repeating sine geometry.
 */
// scheme-mode: semantic — bg from palette[0]; line strokes cycle the fg pool
export const wavyLines: PatternGenerator = {
  name: 'wavy-lines',
  displayName: 'Wavy Lines',
  description: 'Smooth wavy lines stacked in neat, evenly spaced rows, all undulating in gentle parallel curves',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const wavelength = Math.max(12, BASE_WAVELENGTH * granularity);
    const spacing = Math.max(5, BASE_SPACING * granularity);
    const amplitudeRatio = getParam(options, paramDefs, 'amplitudeRatio');
    const strokeWidthRatio = getParam(options, paramDefs, 'strokeRatio');
    const amplitude = spacing * amplitudeRatio;
    const lineWidth = Math.max(1.5, spacing * strokeWidthRatio);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    const rows = Math.ceil(height / spacing) + 4;
    const stepX = Math.max(2, wavelength / 16);
    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, spacing);

    for (let row = -2; row < rows; row++) {
      const baseY = row * spacing + oy;
      const color = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.strokeStyle = color;
      ctx.beginPath();
      let first = true;
      for (let x = -stepX; x <= width + stepX; x += stepX) {
        const y = baseY + Math.sin((x / wavelength) * 2 * Math.PI) * amplitude;
        if (first) {
          ctx.moveTo(x, y);
          first = false;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
  },
};

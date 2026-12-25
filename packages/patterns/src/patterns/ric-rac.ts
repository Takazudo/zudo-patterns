import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales zigzag wavelength + row spacing together.
  granularityParam(),
  // [rng-choice] Row color rotation offset drawn once from rng.
  colorOffsetParam(),
  {
    // [hardcoded-const] Zigzag amplitude as a fraction of row spacing (was 0.32).
    key: 'amplitudeRatio',
    label: 'Amplitude',
    type: 'slider',
    min: 0.05,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.32,
    advanced: true,
  },
  {
    // [hardcoded-const] Ribbon stroke width as a fraction of row spacing (was 0.34).
    key: 'ribbonWidth',
    label: 'Ribbon Width',
    type: 'slider',
    min: 0.1,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.34,
    advanced: true,
  },
];

const BASE_WAVELENGTH = 36;
const BASE_SPACING = 26;

/**
 * Ric-Rac — rows of rounded zigzag ribbon (rick-rack trim). Each ribbon is a
 * triangle wave drawn with round joins so the corners read as soft loops, then
 * the row is repeated evenly down the canvas in cycling palette colours.
 */
// scheme-mode: semantic — bg from palette[0]; ribbon strokes cycle the fg pool
export const ricRac: PatternGenerator = {
  name: 'ric-rac',
  displayName: 'Ric-Rac',
  description: 'Rows of rounded zigzag ribbon trim in cycling palette colours',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const wavelength = Math.max(10, BASE_WAVELENGTH * granularity);
    const spacing = Math.max(8, BASE_SPACING * granularity);
    const amplitudeRatio = getParam(options, paramDefs, 'amplitudeRatio');
    const ribbonWidthRatio = getParam(options, paramDefs, 'ribbonWidth');
    const amplitude = spacing * amplitudeRatio;
    const ribbonWidth = Math.max(2.5, spacing * ribbonWidthRatio);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = ribbonWidth;

    const rows = Math.ceil(height / spacing) + 4;
    const half = wavelength / 2;

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, spacing);

    for (let row = -2; row < rows; row++) {
      const baseY = row * spacing + oy;
      const color = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.strokeStyle = color;
      ctx.beginPath();
      let up = true;
      let first = true;
      // Triangle-wave vertices every half-wavelength; round joins soften them.
      for (let x = -wavelength; x <= width + wavelength; x += half) {
        const y = baseY + (up ? -amplitude : amplitude);
        if (first) {
          ctx.moveTo(x, y);
          first = false;
        } else {
          ctx.lineTo(x, y);
        }
        up = !up;
      }
      ctx.stroke();
    }
  },
};

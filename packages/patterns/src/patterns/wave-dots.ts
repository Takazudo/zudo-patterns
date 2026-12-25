import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales dot spacing, row spacing, and wavelength.
  granularityParam(),
  // [rng-choice] Palette rotation offset for row colors (was floor(rand()*fgColors.length)).
  colorOffsetParam(),
  {
    // [hardcoded-const] Wave amplitude as a fraction of row spacing (was 0.4).
    key: 'amplitudeRatio',
    label: 'Wave Amplitude',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.4,
  },
  {
    // [hardcoded-const] Dot radius as a fraction of dot spacing (was 0.22).
    key: 'dotSizeRatio',
    label: 'Dot Size',
    type: 'slider',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.22,
  },
];

const BASE_DOT_SPACING = 16;
const BASE_ROW_SPACING = 24;
const BASE_WAVELENGTH = 80;

/**
 * Wave Dots — rows of evenly-spaced dots whose vertical position follows a flat
 * even sine, so each row reads as a dotted wave. Regular geometric spacing in
 * both axes — a clean, calm dotted background.
 */
// scheme-mode: semantic — bg from palette[0]; dot fills cycle the fg pool
export const waveDots: PatternGenerator = {
  name: 'wave-dots',
  displayName: 'Wave Dots',
  description: 'Rows of evenly spaced dots that rise and dip to trace smooth, gentle wave curves across the surface',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const dotSpacing = Math.max(5, BASE_DOT_SPACING * granularity);
    const rowSpacing = Math.max(8, BASE_ROW_SPACING * granularity);
    const wavelength = Math.max(16, BASE_WAVELENGTH * granularity);
    const amplitudeRatio = getParam(options, paramDefs, 'amplitudeRatio');
    const dotSizeRatio = getParam(options, paramDefs, 'dotSizeRatio');
    const amplitude = rowSpacing * amplitudeRatio;
    const dotRadius = Math.max(1.5, dotSpacing * dotSizeRatio);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rows = Math.ceil(height / rowSpacing) + 4;
    const cols = Math.ceil(width / dotSpacing) + 4;

    // Center the dot lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, dotSpacing);
    // Row spacing may differ from column spacing; compute row offset independently.
    const { oy: rowOy } = centeredGridOrigin(width, height, rowSpacing);

    for (let row = -2; row < rows; row++) {
      const baseY = row * rowSpacing + rowOy;
      const color = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.fillStyle = color;
      for (let col = -2; col < cols; col++) {
        const x = col * dotSpacing + ox;
        const y = baseY + Math.sin((x / wavelength) * 2 * Math.PI) * amplitude;
        if (x + dotRadius < 0 || x - dotRadius > width) continue;
        ctx.beginPath();
        ctx.arc(x, y, dotRadius, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  },
};

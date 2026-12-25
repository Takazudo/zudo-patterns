import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales band thickness + wavelength together.
  granularityParam(),
  // [rng-choice] Palette rotation offset for band colors (was floor(rand()*fgColors.length)).
  colorOffsetParam(),
  {
    // [hardcoded-const] Wave amplitude as a fraction of band thickness (was 0.6).
    key: 'amplitudeRatio',
    label: 'Wave Amplitude',
    type: 'slider',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    // [hardcoded-const] Wavelength as a multiple of band thickness (was BASE_WAVELENGTH/BASE_BAND ≈ 2.67x).
    // Controls how many wave cycles fit per band — independent of amplitude.
    key: 'wavelengthRatio',
    label: 'Wavelength',
    type: 'slider',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.67,
    advanced: true,
  },
];

const BASE_BAND = 30;

/**
 * Wavy Bands — alternating-colour undulating horizontal bands. Each band is a
 * filled ribbon bounded above and below by the SAME flat sine, so the whole
 * stack reads as even, parallel waves. Flat geometric sine — NOT concentric
 * ripples (hamon) and NOT painterly waves (nami).
 */
// scheme-mode: semantic — bg from palette[0]; band fills alternate the fg pool
export const wavyBands: PatternGenerator = {
  name: 'wavy-bands',
  displayName: 'Wavy Bands',
  description: 'Alternating-color bands that ripple and undulate in smooth parallel waves across the surface',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const band = Math.max(8, BASE_BAND * granularity);
    const amplitudeRatio = getParam(options, paramDefs, 'amplitudeRatio');
    const wavelengthRatio = getParam(options, paramDefs, 'wavelengthRatio');
    // Wavelength scaled by band thickness so wave cycles remain visually proportional.
    const wavelength = Math.max(4, band * wavelengthRatio);
    const amplitude = band * amplitudeRatio;

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const stepX = Math.max(2, wavelength / 24);

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, band);

    // Draw a filled ribbon for each band: trace its top sine left→right, then
    // its bottom sine right→left, and fill the enclosed area.
    const rows = Math.ceil((height + amplitude * 2) / band) + 4;
    const wave = (x: number, baseY: number) =>
      baseY + Math.sin((x / wavelength) * 2 * Math.PI) * amplitude;

    for (let row = -2; row < rows; row++) {
      const topBase = row * band + oy;
      const bottomBase = (row + 1) * band + oy;
      const color = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-stepX, wave(-stepX, topBase));
      for (let x = -stepX; x <= width + stepX; x += stepX) {
        ctx.lineTo(x, wave(x, topBase));
      }
      for (let x = width + stepX; x >= -stepX; x -= stepX) {
        ctx.lineTo(x, wave(x, bottomBase));
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};

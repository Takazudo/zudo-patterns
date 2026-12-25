import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'bandWidth',
    label: 'Band Width (Granularity)',
    type: 'slider',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'bladeLength',
    label: 'Blade Length',
    type: 'slider',
    min: 0.6,
    max: 1.6,
    step: 0.1,
    defaultValue: 1,
  },
  // rng-choice: band color rotation offset into the fg pool.
  colorOffsetParam(),
  {
    // Diagonal band angle in degrees. hardcoded-const: was -45° (rotate(-PI/4)).
    key: 'bandAngleDeg',
    label: 'Band Angle',
    type: 'slider',
    min: -90,
    max: 90,
    step: 5,
    defaultValue: -45,
    advanced: true,
  },
  {
    // Accent (mata) stroke width as fraction of band width.
    // hardcoded-const: was band * 0.08; default keeps today's look.
    key: 'accentStrokeWidth',
    label: 'Accent Stroke Width',
    type: 'slider',
    min: 0.02,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.08,
    advanced: true,
  },
  {
    // Accent color offset from band fill color (pick(b + this)).
    // hardcoded-const: was +2; default keeps today's look.
    key: 'accentColorOffset',
    label: 'Accent Color Offset',
    type: 'slider',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 2,
    advanced: true,
  },
];

/**
 * Batik Parang — Indonesian diagonal parang motif. Slanted parallel bands run
 * along a 45° axis; each band repeats the curved blade / S-shaped "parang
 * rusak" motif, and adjacent bands are offset by half a motif so the blades
 * interlock into the classic diagonal cascade.
 */
// scheme-mode: semantic — bg fill + diagonal blade bands, alternating band colors from fg pool
export const batikParang: PatternGenerator = {
  name: 'batik-parang',
  displayName: 'Batik Parang',
  description: 'Indonesian diagonal parang blade/S-motif bands offset by half',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const baseBand = Math.max(width, height) / getParam(options, paramDefs, 'bandWidth');
    const band = baseBand * 0.9; // width of one diagonal band (shrink factor, keeping 0.9 hardcoded as aesthetic default)
    const bladeLen = band * 2.2 * getParam(options, paramDefs, 'bladeLength');
    const bandAngleRad = (getParam(options, paramDefs, 'bandAngleDeg') * Math.PI) / 180;
    const accentStrokeWidthFrac = getParam(options, paramDefs, 'accentStrokeWidth');
    const accentColorOffset = Math.round(getParam(options, paramDefs, 'accentColorOffset'));

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    // Rotate the whole drawing by bandAngleDeg about the center so bands run diagonally,
    // then tile in the rotated frame across an over-sized region to cover the corners.
    const diag = Math.sqrt(width * width + height * height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(bandAngleRad);
    ctx.translate(-diag / 2, -diag / 2);

    const numBands = Math.ceil(diag / band) + 2;
    const bladesPerBand = Math.ceil(diag / bladeLen) + 2;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (let b = -1; b < numBands; b++) {
      const x0 = b * band;
      const fill = pick(b);
      const accent = pick(b + accentColorOffset);
      // Half-motif offset on alternate bands so blades interlock.
      const yShift = b % 2 === 0 ? 0 : bladeLen / 2;

      for (let i = -1; i < bladesPerBand; i++) {
        const y0 = i * bladeLen - yShift;

        // S-shaped parang blade: a filled lens drawn as two quadratic curves
        // sweeping through the band, with a small "mata" (eye) accent slash.
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(x0 + band * 0.95, y0 + bladeLen * 0.25, x0 + band, y0 + bladeLen * 0.6);
        ctx.quadraticCurveTo(x0 + band * 0.6, y0 + bladeLen * 0.85, x0 + band * 0.45, y0 + bladeLen);
        ctx.quadraticCurveTo(x0 + band * 0.05, y0 + bladeLen * 0.75, x0, y0 + bladeLen * 0.4);
        ctx.closePath();
        ctx.fill();

        // Accent slash between blades (the diagonal divider band).
        ctx.strokeStyle = accent;
        ctx.lineWidth = Math.max(0.6, band * accentStrokeWidthFrac);
        ctx.beginPath();
        ctx.moveTo(x0 + band * 0.15, y0 + bladeLen * 0.5);
        ctx.quadraticCurveTo(x0 + band * 0.5, y0 + bladeLen * 0.55, x0 + band * 0.85, y0 + bladeLen * 0.7);
        ctx.stroke();
      }
    }

    ctx.restore();
  },
};

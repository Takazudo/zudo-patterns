import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // Density of the random ink grain — base coverage before the tonal sweep.
    key: 'grainDensity',
    label: 'Grain Density',
    type: 'slider',
    min: 0.2,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    key: 'sweepAngle',
    label: 'Tone Sweep Angle',
    type: 'slider',
    min: 0,
    max: 180,
    step: 5,
    defaultValue: 30,
  },
  {
    // Contrast of the tonal sweep that biases where grain accumulates.
    key: 'toneContrast',
    label: 'Tone Contrast',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Mezzotint grain — the printmaking tone where a roughened plate holds ink as
 * countless irregular specks rather than a regular screen. Random per-cell ink
 * dots accumulate denser in the dark end of a tonal sweep, giving the velvety,
 * gridless gradient that distinguishes mezzotint from halftone dots.
 */
// scheme-mode: semantic — bg + mezzotint ink grain from fg pool
export const mezzotintGrain: PatternGenerator = {
  name: 'mezzotint-grain',
  displayName: 'Mezzotint Grain',
  description:
    'Mezzotint printmaking tone: irregular ink specks pack denser toward the dark end of a soft sweep, a velvety gridless gradient unlike any regular halftone screen.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    // Grain speck footprint scales with granularity (larger = coarser tooth).
    const speck = Math.max(1, Math.round(2 * granularity));
    const grainDensity = getParam(options, paramDefs, 'grainDensity');
    const sweepAngle = (getParam(options, paramDefs, 'sweepAngle') * Math.PI) / 180;
    const toneContrast = getParam(options, paramDefs, 'toneContrast');

    // Unconditional rand draw: pick the ink color for the grain.
    const ink = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const [ir, ig, ib] = hexToRgb(ink);
    const [br, bgc, bb] = hexToRgb(bg);

    const dx = Math.cos(sweepAngle);
    const dy = Math.sin(sweepAngle);
    const diag = Math.abs(width * dx) + Math.abs(height * dy) || 1;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Iterate the grain on a speck-sized lattice (bounded by width*height).
    const cols = Math.ceil(width / speck);
    const rows = Math.ceil(height / speck);

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = gx * speck;
        const py = gy * speck;

        // Tonal sweep 0..1 → ink probability (darker end packs more grain).
        let tone = (px * dx + py * dy) / diag;
        tone = tone * toneContrast + (1 - toneContrast) * 0.5;
        const inkProb = grainDensity * (0.25 + tone * 0.75);

        // Unconditional draw keeps the PRNG sequence stable per speck.
        const r = rand();
        const isInk = r < inkProb;
        const cr = isInk ? ir : br;
        const cg = isInk ? ig : bgc;
        const cb = isInk ? ib : bb;

        // Stamp the speck footprint.
        const x1 = Math.min(width, px + speck);
        const y1 = Math.min(height, py + speck);
        for (let y = py; y < y1; y++) {
          for (let x = px; x < x1; x++) {
            const idx = (y * width + x) * 4;
            data[idx] = cr;
            data[idx + 1] = cg;
            data[idx + 2] = cb;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};

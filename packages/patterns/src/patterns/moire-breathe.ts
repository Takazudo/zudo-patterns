import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringGap',
    label: 'Ring Spacing',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'breathe',
    label: 'Breathe Depth',
    min: 0.04,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * moire-breathe — two superimposed concentric-ring gratings centred near
 * opposite sides of the canvas. The second grating's radial frequency breathes
 * while its centre traces a small circular orbit, so the moiré interference
 * fringes between the two grids swell, contract, and slowly wander — a living,
 * breathing moiré.
 *
 * Motion: both the frequency breathe and the centre orbit complete one full
 * cycle over the 4s loop, so the fringe pattern at t=0 matches t=4s — seamless.
 */
// scheme-mode: duotone — two ring colours XOR-combined into moiré fringes
export const moireBreathe: PatternGenerator = {
  name: 'moire-breathe',
  displayName: 'Moire Breathe',
  description: 'Two offset concentric-ring gratings whose interference fringes slowly swell and contract as one grating breathes in frequency, pulsing moiré bands across the field',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 2, composite_4_p75_ms: 4 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternColors(options);

    const { width, height, rand } = options;
    const ringGap = getParam(options, paramDefs, 'ringGap');
    const breathe = getParam(options, paramDefs, 'breathe');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Structural-only: pick the two fringe colours.
    const base = Math.floor(rand() * palette.length);
    const cOn = palette[base % palette.length];
    const cOff = palette[(base + 4) % palette.length];

    // granularity scales the base ring frequency — finer granularity packs the
    // rings tighter, producing denser moiré beating.
    const gap = Math.max(1.5, ringGap / granularity);
    // Two centres on opposite thirds so the two grids overlap asymmetrically;
    // the second centre orbits a small circle over the loop so the fringes wander.
    const ax = width * 0.34;
    const ay = height * 0.5;
    const orbit = Math.min(width, height) * 0.08;
    const bx = width * 0.66 + Math.cos(phase) * orbit;
    const by = height * 0.5 + Math.sin(phase) * orbit;

    // Second grid's frequency breathes around the first's.
    const freqA = (Math.PI * 2) / gap;
    const freqB = freqA * (1 + breathe * Math.sin(phase));

    const img = ctx.createImageData(width, height);
    const data = img.data;
    const onRgb = hexRgb(cOn);
    const offRgb = hexRgb(cOff);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const da = Math.hypot(x - ax, y - ay);
        const db = Math.hypot(x - bx, y - by);
        // XOR of the two square-wave ring gratings → moiré fringe mask.
        const wa = Math.sin(da * freqA) >= 0 ? 1 : 0;
        const wb = Math.sin(db * freqB) >= 0 ? 1 : 0;
        const on = wa ^ wb;
        const rgb = on ? onRgb : offRgb;
        const i = (y * width + x) * 4;
        data[i] = rgb[0];
        data[i + 1] = rgb[1];
        data[i + 2] = rgb[2];
        data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  },
};

function hexRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '');
  if (h.length === 3) {
    h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  }
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

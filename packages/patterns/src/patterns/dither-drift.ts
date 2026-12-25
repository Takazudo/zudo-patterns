import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const BAYER_4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cell',
    label: 'Cell Size',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * dither-drift — a 4×4 ordered (Bayer) dither field whose threshold lattice
 * scrolls diagonally across the canvas, so the speckle texture flows like
 * a conveyor of grain. Distinct from the static `ordered-dither` / `bayer-dither`
 * members: the threshold sampling origin marches over time instead of being fixed.
 *
 * Motion: the Bayer lookup is offset by a diagonal march = round(phase/2π · 4 · cycles)
 * cells; an integer number of full 4-cell wraps over 4s makes t=0 ≡ t=4s.
 */
// scheme-mode: two-tone — lit cells use one fg, dark cells use bg
export const ditherDrift: PatternGenerator = {
  name: 'dither-drift',
  displayName: 'Dither Drift',
  description: 'An ordered Bayer dither lattice that scrolls diagonally, sending its speckle grain flowing across the canvas like a conveyor of ink dust',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(2, Math.round(getParam(options, paramDefs, 'cell') / granularity));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    // Diagonal march in whole Bayer cells; wraps cleanly every 4 cells.
    const march = Math.round((phase / (Math.PI * 2)) * 4) % 4;
    const ink = fgColors.length > 0 ? fgColors[0] : bg;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const bx = (gx + march) & 3;
        const by = (gy + march) & 3;
        const thresh = BAYER_4[by][bx];
        // Static brightness gradient left→right gives a tone ramp to dither over.
        const tone = (gx * cell) / width;
        if (tone * 16 > thresh) {
          ctx.fillStyle = ink;
          ctx.fillRect(gx * cell, gy * cell, cell, cell);
        }
      }
    }
  },
};

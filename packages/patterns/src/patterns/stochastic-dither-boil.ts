import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Grain Size',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'coverage',
    label: 'Ink Coverage',
    min: 0.2,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'boilCycles',
    label: 'Boil Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * stochastic-dither-boil — a frequency-modulated (stochastic / FM) dither: ink grains
 * scattered with no fixed grid, whose on/off state "boils" — each grain's threshold
 * is pushed past coverage by a per-grain phase-shifted sine, so the speckle field
 * shimmers and reshuffles like animated error-diffusion noise.
 *
 * Motion: grain k flips when sin(phase + k·golden) crosses the coverage line; phase
 * completes integer cycles over 4s (seamless). The per-grain golden-ratio phase makes
 * the boil look incoherent; t=0 already shows a populated field (phase offset).
 */
// scheme-mode: indexed — lit grains cycle through fgColors deterministically
export const stochasticDitherBoil: PatternGenerator = {
  name: 'stochastic-dither-boil',
  displayName: 'Stochastic Dither Boil',
  description: 'A grid-free FM dither of scattered ink grains that boil on and off like animated error-diffusion noise, shimmering as the speckle field reshuffles',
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

    const { width, height, rand } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(1, Math.round(getParam(options, paramDefs, 'cellSize') / granularity));
    const coverage = getParam(options, paramDefs, 'coverage');
    const boilCycles = Math.round(getParam(options, paramDefs, 'boilCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, boilCycles);

    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);

    // Per-grain static random base (seeded) keeps the boil deterministic per seed.
    // 0.6180339887 = golden-ratio conjugate; spreads per-grain phases so flips look incoherent.
    const golden = 0.6180339887;
    let k = 0;
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const base = rand();
        // Grain lights when its boiling threshold drops below the coverage line.
        const wobble = 0.5 + 0.5 * Math.sin(phase + k * golden * Math.PI * 2);
        const threshold = base * 0.5 + wobble * 0.5;
        k++;
        if (threshold > 1 - coverage) {
          ctx.fillStyle = palette[(gx + gy) % palette.length];
          ctx.fillRect(gx * cell, gy * cell, cell, cell);
        }
      }
    }
  },
};

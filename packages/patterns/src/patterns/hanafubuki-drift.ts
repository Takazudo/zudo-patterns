import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'petalCount',
    label: 'Petal Count',
    min: 20,
    max: 120,
    step: 5,
    defaultValue: 60,
  },
  {
    type: 'slider',
    key: 'swayCycles',
    label: 'Sway Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * hanafubuki-drift — a continuous flurry of cherry-blossom (桜) petals that fall
 * diagonally and sway side to side, looping seamlessly so the snowfall of petals
 * never stalls.
 *
 * Motion: each petal descends by a normalized fall-progress derived from
 * loopPhase (one full descent per loop) and sways horizontally on a sine driven
 * by the same phase; t=0 and t=4s render identically.
 */
// scheme-mode: indexed — petals are tinted across fgColors by their structural index
export const hanafubukiDrift: PatternGenerator = {
  name: 'hanafubuki-drift',
  displayName: 'Hanafubuki Drift',
  description: 'A drifting flurry of cherry-blossom petals falling diagonally and swaying side to side, looping the iconic manga sakura-snow scene',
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
    const petalCount = Math.round(getParam(options, paramDefs, 'petalCount'));
    const swayCycles = Math.round(getParam(options, paramDefs, 'swayCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // fall-progress wraps 0..1 once per loop (cycles=1); sway uses swayCycles.
    const fall = loopPhase(options.timeSec, 4, 1) / (Math.PI * 2);
    const swayPhase = loopPhase(options.timeSec, 4, swayCycles);

    // Granularity scales petal size: higher granularity = smaller petals.
    const petalSize = Math.max(2, (Math.min(width, height) / 16) / granularity);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const total = petalCount + 4;
    for (let i = 0; i < total; i++) {
      // rand is structural only: fixes each petal's column, depth and seed phase.
      const col = options.rand();
      const depth = 0.5 + options.rand() * 0.5;
      const seedPhase = options.rand() * Math.PI * 2;
      const spin = options.rand() * Math.PI * 2;

      const baseX = col * (width + petalSize * 2) - petalSize;
      const sway = Math.sin(swayPhase + seedPhase) * petalSize * 2;
      const x = baseX + sway;
      // Wrap vertical position so petals re-enter from the top seamlessly.
      const yProg = (col + fall * depth) % 1;
      const y = yProg * (height + petalSize * 2) - petalSize;

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(spin + swayPhase * 0.5 + seedPhase);
      ctx.fillStyle = palette[i % palette.length];
      // Simple petal: an ellipse-like notched oval.
      ctx.beginPath();
      ctx.ellipse(0, 0, petalSize * depth, petalSize * 0.55 * depth, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'frequency',
    label: 'Wave Frequency',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'levels',
    label: 'Contour Levels',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'travelCycles',
    label: 'Travel Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * cross-swell-interference — two diagonal wave trains crossing at right angles;
 * where their crests meet the surface heaps up and where troughs meet it sinks,
 * producing a shifting cross-hatched swell of moving diamond cells, like a
 * harbour where two sets of waves overlap.
 *
 * Motion: both trains scroll with the same `phase` (integer cycles over 4s) in
 * opposing diagonals, so the interference lattice slides and reseats seamlessly.
 * rand only selects the contour-band colours.
 */
// scheme-mode: indexed — interference contour bands cycle through fgColors
export const crossSwellInterference: PatternGenerator = {
  name: 'cross-swell-interference',
  displayName: 'Cross Swell Interference',
  description: 'Two diagonal wave trains crossing at right angles whose crests heap into a shifting lattice of moving diamonds, like a harbour where swells overlap',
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
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const frequency = Math.round(getParam(options, paramDefs, 'frequency'));
    const levels = Math.round(getParam(options, paramDefs, 'levels'));
    const travelCycles = Math.round(getParam(options, paramDefs, 'travelCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, travelCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity controls the sample cell size of the height field.
    const cell = Math.max(2, Math.round(5 / granularity));
    const k = (Math.PI * 2 * frequency) / Math.max(width, height);

    // Precompute band colours (fixed count → byte-stable).
    const bandColors: string[] = [];
    for (let i = 0; i < levels + 1; i++) {
      bandColors.push(lerpColor(bg, palette[i % palette.length], (i + 1) / (levels + 1)));
    }

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        // Two crossing trains: one along (x+y), one along (x−y).
        const a = Math.sin((x + y) * k - phase);
        const b = Math.sin((x - y) * k + phase);
        const h = (a + b) * 0.5; // −1..1
        const band = Math.min(levels, Math.floor(((h + 1) / 2) * (levels + 1)));
        ctx.fillStyle = bandColors[band];
        ctx.fillRect(x, y, cell, cell);
      }
    }
  },
};

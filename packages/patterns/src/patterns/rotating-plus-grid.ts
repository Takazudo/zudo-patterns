import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Grid Columns',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'orbitCycles',
    label: 'Orbit Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * rotating-plus-grid — a fixed lattice of plus marks where the WHOLE grid orbits
 * as one rigid body around the canvas center, and each plus stays axis-aligned
 * (it does not spin in place). The effect is a constellation of crosses
 * sweeping around like the face of a slow clock. Distinct from spinning-crosses,
 * where each cross rotates individually and the lattice stays put.
 *
 * Motion: every plus position is rotated by the same angle = loopPhase about the
 * center; integer cycles over 4s make t=0 ≡ t=4s (seamless).
 */
// scheme-mode: indexed — each plus is colored by its lattice index
export const rotatingPlusGrid: PatternGenerator = {
  name: 'rotating-plus-grid',
  displayName: 'Rotating Plus Grid',
  description: 'A whole lattice of axis-aligned plus marks orbiting as one rigid body around the canvas center, sweeping like the face of a slow clock',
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
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const cycles = Math.round(getParam(options, paramDefs, 'orbitCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCols = Math.max(2, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / cell) + 6;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, cycles);
    const cx = width / 2;
    const cy = height / 2;
    const cos = Math.cos(phase);
    const sin = Math.sin(phase);
    const arm = cell * 0.34;
    const thick = cell * 0.14;

    // Extra lattice rows/cols so corners stay filled as the grid swings.
    for (let gy = -3; gy < rows; gy++) {
      for (let gx = -3; gx < effCols + 3; gx++) {
        const lx = gx * cell + cell / 2 - cx;
        const ly = gy * cell + cell / 2 - cy;
        const rx = lx * cos - ly * sin + cx;
        const ry = lx * sin + ly * cos + cy;
        ctx.fillStyle = palette[(gx + gy * 2 + 30) % palette.length];
        ctx.fillRect(rx - arm, ry - thick / 2, arm * 2, thick);
        ctx.fillRect(rx - thick / 2, ry - arm, thick, arm * 2);
      }
    }
  },
};

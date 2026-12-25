import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cell',
    label: 'Cell Size',
    min: 14,
    max: 40,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 3,
    // Odd-only (1 or 3): an even cycle count makes a 2s half-loop coincide with
    // a whole sub-period, freezing the apparent motion at the loop midpoint.
    step: 2,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * pulsing-circle-grid — a regular grid of filled circles whose radii swell and
 * shrink in a diagonal traveling wave, so the dots appear to throb in sequence
 * across the field rather than all at once.
 *
 * Motion: each cell's radius is a cosine of loopPhase offset by its grid index,
 * producing a diagonal ripple; the integer cycle count keeps t=0 ≡ t=4s.
 */
// scheme-mode: indexed — grid columns cycle through palette colors
export const pulsingCircleGrid: PatternGenerator = {
  name: 'pulsing-circle-grid',
  displayName: 'Pulsing Circle Grid',
  description: 'A lattice of filled dots whose radii throb in a diagonal traveling wave, swelling and shrinking in staggered sequence across the grid',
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
    const baseCell = getParam(options, paramDefs, 'cell');
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity tightens the grid: bigger granularity = smaller cells.
    const cell = Math.max(8, baseCell / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, waveCycles);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const maxR = cell * 0.46;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // Diagonal phase offset makes the pulse travel across the grid.
        const local = phase - (c + r) * 0.6;
        const radius = maxR * (0.55 + 0.45 * Math.cos(local));
        const cx = c * cell + ox + cell / 2;
        const cy = r * cell + oy + cell / 2;
        ctx.fillStyle = palette[((c % palette.length) + palette.length) % palette.length];
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.5, radius), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};

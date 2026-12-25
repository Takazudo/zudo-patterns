import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Marker Columns',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * sequential-blink — a grid of small cross markers where a single bright "lit"
 * marker travels through the grid in reading order (left-to-right, top-to-bottom)
 * like a marquee chase light. Unlit cells stay dim; the lit cell pops to full
 * size and a brighter palette color.
 *
 * Motion: a continuous head position = phase maps to a fractional cell index that
 * wraps; integer sweep cycles over 4s make t=0 ≡ t=4s (seamless chase).
 */
// scheme-mode: indexed — the chasing marker pulls a brighter foreground color
export const sequentialBlink: PatternGenerator = {
  name: 'sequential-blink',
  displayName: 'Sequential Blink',
  description: 'A chase-light grid of cross markers where a single lit marker travels in reading order like a marquee, leaving dim crosses in its wake',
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
    const cycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCols = Math.max(3, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / cell) + 4;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // phase ∈ [0, 2π·cycles); map to a fractional position along the cell chain.
    const phase = loopPhase(options.timeSec, 4, cycles);
    const total = effCols * rows;
    const head = ((phase / (Math.PI * 2)) % 1) * total;

    let idx = 0;
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < effCols; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        // Distance from the chase head along the linear index, wrapped.
        let d = Math.abs(idx - head);
        d = Math.min(d, total - d);
        const lit = Math.max(0, 1 - d / 1.5);
        const arm = cell * (0.16 + 0.22 * lit);
        const thick = cell * (0.07 + 0.09 * lit);
        ctx.fillStyle = lit > 0.5 ? palette[(gy + 1) % palette.length] : palette[0];
        ctx.globalAlpha = 0.35 + 0.65 * lit;
        ctx.fillRect(cx - arm, cy - thick / 2, arm * 2, thick);
        ctx.fillRect(cx - thick / 2, cy - arm, thick, arm * 2);
        idx++;
      }
    }
    ctx.globalAlpha = 1;
  },
};

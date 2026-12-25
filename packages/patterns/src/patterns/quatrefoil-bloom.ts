import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Quatrefoil Columns',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'bloomCycles',
    label: 'Bloom Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * Draws a quatrefoil — four overlapping lobes (top, right, bottom, left) plus a
 * central square — as a single filled silhouette at the given petal radius.
 */
function drawQuatrefoil(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  reach: number,
  petal: number,
): void {
  ctx.beginPath();
  // Four lobes arranged on the diagonals' axes (up/right/down/left).
  ctx.arc(cx, cy - reach, petal, 0, Math.PI * 2);
  ctx.arc(cx + reach, cy, petal, 0, Math.PI * 2);
  ctx.arc(cx, cy + reach, petal, 0, Math.PI * 2);
  ctx.arc(cx - reach, cy, petal, 0, Math.PI * 2);
  ctx.fill();
  // Central square knits the four lobes into one solid quatrefoil body.
  ctx.fillRect(cx - reach, cy - reach, reach * 2, reach * 2);
}

/**
 * quatrefoil-bloom — a lattice of quatrefoil motifs that bloom open and closed:
 * the four petals swell outward and the whole motif slowly rotates as one. A
 * traveling phase offset across the grid makes neighbouring quatrefoils bloom
 * slightly out of step, so the field ripples like a field of opening flowers.
 *
 * Motion: petal reach = base + bloom(phase + spatial offset), AND a continuous
 * directional spin term (not derived from the bloom phase) so the still-frame at
 * t=0 already sits mid-rotation — t=0 differs from any half-loop frame.
 */
// scheme-mode: indexed — each quatrefoil takes a foreground color by lattice index
export const quatrefoilBloom: PatternGenerator = {
  name: 'quatrefoil-bloom',
  displayName: 'Quatrefoil Bloom',
  description: 'A lattice of four-petal quatrefoils that bloom open and shut in a traveling ripple while the whole field slowly rotates like opening flowers',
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
    const cycles = Math.round(getParam(options, paramDefs, 'bloomCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCols = Math.max(2, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / cell) + 4;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, cycles);
    // Continuous spin: one full turn over the loop, independent of bloom phase,
    // so t=0 is already mid-rotation (defeats half-loop symmetry).
    const spin = loopPhase(options.timeSec, 4, 1);
    const cos = Math.cos(spin);
    const sin = Math.sin(spin);

    const base = cell * 0.16;
    const swing = cell * 0.12;
    const petal = cell * 0.2;

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < effCols + 2; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        // Spatial offset → a traveling bloom wave across the lattice.
        const local = phase + (gx + gy) * 0.6;
        const reach = base + swing * (0.5 + 0.5 * Math.sin(local));

        ctx.save();
        ctx.translate(cx, cy);
        // Rotate the motif rigidly (cos/sin already computed once per frame).
        ctx.transform(cos, sin, -sin, cos, 0, 0);
        ctx.fillStyle = palette[(gx + gy * 3 + 21) % palette.length];
        drawQuatrefoil(ctx, 0, 0, reach, petal);
        ctx.restore();
      }
    }
  },
};

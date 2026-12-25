import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Star Columns',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Cascade Speed',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Draws a four-point sparkle star (a concave diamond) at the given radius. The
 * waist controls how pinched the arms are — small waist = sharp spark.
 */
function drawSpark(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  waist: number,
): void {
  const w = r * waist;
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.quadraticCurveTo(cx + w, cy - w, cx + r, cy);
  ctx.quadraticCurveTo(cx + w, cy + w, cx, cy + r);
  ctx.quadraticCurveTo(cx - w, cy + w, cx - r, cy);
  ctx.quadraticCurveTo(cx - w, cy - w, cx, cy - r);
  ctx.closePath();
  ctx.fill();
}

/**
 * star-spark-cascade — a dense grid of four-point sparkle stars whose brightness
 * and size pulse in a diagonal cascade: each wave of sparkle sweeps from one
 * corner across to the other, like light running over a sequinned surface. A
 * star is at its brightest as the wavefront passes its diagonal position.
 *
 * Motion: spark intensity = raised-sine of (phase − diagonal·k). The phase is a
 * pure forward scroll along the diagonal coordinate, so the wavefront is at a
 * different place at every instant — t=0 sits mid-cascade and differs from any
 * half-loop frame (no standing-wave symmetry).
 */
// scheme-mode: indexed — each star takes a foreground color by its diagonal band
export const starSparkCascade: PatternGenerator = {
  name: 'star-spark-cascade',
  displayName: 'Star Spark Cascade',
  description: 'A dense grid of four-point sparkle stars that brighten and swell in diagonal waves, like light running across a sequinned surface',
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
    const cycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCols = Math.max(2, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / cell) + 4;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Forward scrolling phase along the diagonal — integer cycles loop seamlessly,
    // and because it is a pure scroll (not a standing pulse) t=0 ≠ t=loop/2.
    const phase = loopPhase(options.timeSec, 4, cycles);
    const baseR = cell * 0.18;
    const swing = cell * 0.22;
    const waist = 0.34;

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < effCols + 2; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        // Diagonal coordinate drives the wavefront; sparkle peaks as it passes.
        const diag = (gx + gy) * 0.9;
        const wave = 0.5 + 0.5 * Math.sin(phase - diag);
        const r = baseR + swing * wave;
        // Brightness rides the same wave, so the cascade reads as light sweeping by.
        const alpha = 0.35 + 0.65 * wave;
        ctx.fillStyle = withAlpha(palette[((gx + gy) % palette.length + palette.length) % palette.length], alpha);
        drawSpark(ctx, cx, cy, r, waist);
      }
    }
  },
};

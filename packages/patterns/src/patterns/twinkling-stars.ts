import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Star Rows',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'twinkleCycles',
    label: 'Twinkle Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outer: number,
  inner: number,
  points: number,
): void {
  ctx.beginPath();
  for (let p = 0; p < points * 2; p++) {
    const r = p % 2 === 0 ? outer : inner;
    const a = (p / (points * 2)) * Math.PI * 2 - Math.PI / 2;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (p === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * twinkling-stars — a grid of five-point stars whose brightness rises and falls
 * out of phase, so the field shimmers like a night sky rather than blinking in
 * unison. Each cell carries a fixed per-cell offset (structural) so the wave of
 * brightness rolls diagonally across the grid over the loop.
 *
 * Motion: each star's scale follows a sine of loopPhase plus its own spatial
 * offset; an integer number of cycles means t=0 ≡ t=4s (seamless).
 */
// scheme-mode: indexed — each star row picks a foreground color in turn
export const twinklingStars: PatternGenerator = {
  name: 'twinkling-stars',
  displayName: 'Twinkling Stars',
  description: 'A night-sky grid of five-point stars whose brightness swells and fades out of phase, rolling a diagonal shimmer wave across the field',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const cycles = Math.round(getParam(options, paramDefs, 'twinkleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effRows = Math.max(2, Math.round(rows * granularity));
    const cell = height / effRows;
    const cols = Math.ceil(width / cell) + 4;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, cycles);

    for (let gy = -2; gy < effRows + 2; gy++) {
      for (let gx = -2; gx < cols; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        // Spatial offset gives each star its own place in the twinkle wave.
        const offset = (gx + gy) * 0.7;
        const bright = 0.5 + 0.5 * Math.sin(phase + offset);
        const outer = (cell * 0.18 + cell * 0.22 * bright);
        ctx.fillStyle = palette[(gx + gy * 3 + 99) % palette.length];
        drawStar(ctx, cx, cy, outer, outer * 0.42, 5);
      }
    }
  },
};

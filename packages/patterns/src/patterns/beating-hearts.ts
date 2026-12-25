import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Heart Columns',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'beatCycles',
    label: 'Beat Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

function drawHeart(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  s: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy + s * 0.35);
  ctx.bezierCurveTo(cx + s, cy - s * 0.35, cx + s * 0.55, cy - s, cx, cy - s * 0.35);
  ctx.bezierCurveTo(cx - s * 0.55, cy - s, cx - s, cy - s * 0.35, cx, cy + s * 0.35);
  ctx.closePath();
  ctx.fill();
}

/**
 * beating-hearts — a grid of hearts that pulse with a lub-dub heartbeat rhythm:
 * a sharp double-thump followed by a rest, rather than a smooth sine. The
 * double-beat is shaped by summing two offset sine lobes so the contraction
 * snaps and then eases, evoking a real cardiac pulse.
 *
 * Motion: heart scale = base + heartbeat(phase); integer beat cycles over 4s
 * make t=0 ≡ t=4s (seamless).
 */
// scheme-mode: indexed — each heart row takes a foreground color in turn
export const beatingHearts: PatternGenerator = {
  name: 'beating-hearts',
  displayName: 'Beating Hearts',
  description: 'A grid of hearts pulsing on a lub-dub cardiac rhythm — a sharp double-thump then a rest — built from two offset sine lobes so the beat snaps and eases',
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
    const cycles = Math.round(getParam(options, paramDefs, 'beatCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCols = Math.max(2, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / cell) + 4;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, cycles);
    // Two offset lobes inside one cycle → a lub-dub double-thump per beat.
    const t = (phase / (Math.PI * 2)) % 1;
    const lub = Math.exp(-Math.pow((t - 0.12) / 0.07, 2));
    const dub = Math.exp(-Math.pow((t - 0.3) / 0.08, 2)) * 0.7;
    const beat = lub + dub;
    const base = cell * 0.3;
    const s = base * (1 + 0.4 * beat);

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < effCols + 2; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        ctx.fillStyle = palette[(gy + gx * 2 + 7) % palette.length];
        drawHeart(ctx, cx, cy, s);
      }
    }
  },
};

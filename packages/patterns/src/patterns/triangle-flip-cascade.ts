import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cascadeCycles',
    label: 'Cascade Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'waveSkew',
    label: 'Wave Skew',
    min: 0,
    max: 2,
    step: 0.1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * triangle-flip-cascade — a wall of upright triangles that flip about their
 * horizontal axis in a left-to-right cascade. Each column lags the one before
 * it (plus a per-row skew), so the flip travels across the grid as a slanted
 * wave front rather than the diagonal card-flip of `triangle-flip-grid`.
 *
 * Motion: each cell's vertical squash is cos(phase − columnLag − rowSkew); phase
 * completes whole turns over the 4s loop so t=0 ≡ t=4s (seamless). A +π/2 phase
 * bias starts t=0 mid-flip (avoids half-loop symmetry where t=0 == t=2).
 */
// scheme-mode: indexed — front/back triangle faces blend between two fgColors picked by cell parity
export const triangleFlipCascade: PatternGenerator = {
  name: 'triangle-flip-cascade',
  displayName: 'Triangle Flip Cascade',
  description: 'A wall of triangles flipping about their base in a slanted left-to-right wave, each column lagging the last so the flip cascades across the grid',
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
    const cascadeCycles = Math.round(getParam(options, paramDefs, 'cascadeCycles'));
    const waveSkew = getParam(options, paramDefs, 'waveSkew');
    const granularity = getParam(options, paramDefs, 'granularity');

    // +π/2 bias: t=0 lands mid-flip, so the still-frame differs from the half-loop frame.
    const phase = loopPhase(options.timeSec, 4, cascadeCycles) + Math.PI / 2;
    const cols = Math.max(3, Math.round(6 * granularity));
    const rows = Math.max(3, Math.round(5 * granularity));
    const cellW = width / cols;
    const cellH = height / rows;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    for (let r = 0; r < rows + 4; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const x = c * cellW;
        const y = r * cellH;
        // Column lag drives the cascade; row skew slants the wave front.
        const lag = c * 0.9 + r * 0.35 * waveSkew;
        const flip = Math.cos(phase - lag);
        const faceUp = flip >= 0;
        const squash = Math.max(0.03, Math.abs(flip));
        const front = palette[(r + c) % palette.length];
        const back = palette[(r + c + 1) % palette.length];
        // Blend the two faces near the edge-on moment for a softer turn.
        const edge = 1 - Math.abs(flip);
        ctx.fillStyle = lerpColor(faceUp ? front : back, faceUp ? back : front, edge * 0.5);

        const midY = y + cellH / 2;
        const half = (cellH / 2) * squash;
        const top = midY - half;
        const bot = midY + half;
        ctx.beginPath();
        if (faceUp) {
          ctx.moveTo(x, bot);
          ctx.lineTo(x + cellW, bot);
          ctx.lineTo(x + cellW / 2, top);
        } else {
          ctx.moveTo(x, top);
          ctx.lineTo(x + cellW, top);
          ctx.lineTo(x + cellW / 2, bot);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

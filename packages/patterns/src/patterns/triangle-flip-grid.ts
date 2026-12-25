import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'flipCycles',
    label: 'Flip Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * triangle-flip-grid — a checkerboard of upright/inverted triangles that flip
 * vertically in a coordinated card-flip motion, the flip travelling diagonally
 * across the grid so adjacent cells turn slightly out of step.
 *
 * Motion: each cell's vertical squash factor is cos(phase − diagonalOffset);
 * phase completes whole turns over the 4s loop, so t=0 ≡ t=4s (seamless) and
 * t=0 is the fully-open still-frame.
 */
// scheme-mode: indexed — alternating triangle faces pick contrasting fgColors by cell parity
export const triangleFlipGrid: PatternGenerator = {
  name: 'triangle-flip-grid',
  displayName: 'Triangle Flip Grid',
  description: 'A checkerboard of triangles that flip vertically like turning cards, the flip rippling diagonally across the grid cell by cell',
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
    const flipCycles = Math.round(getParam(options, paramDefs, 'flipCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, flipCycles);
    const cols = Math.max(2, Math.round(4 * granularity));
    const rows = Math.max(2, Math.round(4 * granularity));
    const cellW = width / cols;
    const cellH = height / rows;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // +4 extra tiling slack so the grid fully covers when scaled.
    for (let r = 0; r < rows + 4; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const x = c * cellW;
        const y = r * cellH;
        const diag = (c + r) * 0.7;
        // Vertical squash factor for the flip; sign decides which face shows.
        const flip = Math.cos(phase - diag);
        const faceUp = flip >= 0;
        const squash = Math.max(0.02, Math.abs(flip));
        const front = palette[(r + c) % palette.length];
        const back = palette[(r + c + 1) % palette.length];
        ctx.fillStyle = faceUp ? front : back;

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

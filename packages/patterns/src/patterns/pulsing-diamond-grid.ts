import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * pulsing-diamond-grid — a regular grid of rhombi that swell and shrink in a
 * synchronized heartbeat, every diamond breathing in unison around its cell
 * center while keeping the lattice spacing fixed.
 *
 * Motion: each diamond's half-extent = base · (0.55 + 0.45·sin²((phase − ring)/2)),
 * where `ring` is the cell's distance from the grid center, so the swell ripples
 * outward from the middle; phase runs whole cycles over 4s so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each diamond is filled from fgColors by its grid index
export const pulsingDiamondGrid: PatternGenerator = {
  name: 'pulsing-diamond-grid',
  displayName: 'Pulsing Diamond Grid',
  description: 'A lattice of rhombi that swell and shrink together in a steady heartbeat, each diamond breathing around its fixed cell center',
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
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const cols = Math.max(2, Math.round(4 * granularity));
    const rows = Math.max(2, Math.round(4 * granularity));
    const cellW = width / cols;
    const cellH = height / rows;

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const midC = (cols + 4) / 2;
    const midR = (rows + 4) / 2;

    for (let r = 0; r < rows + 4; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const cx = c * cellW + cellW / 2;
        const cy = r * cellH + cellH / 2;
        // Distance from grid center drives an outward-rippling swell.
        const ring = Math.hypot(c - midC, r - midR) * 0.8;
        const s = Math.sin((phase - ring) / 2);
        const swell = 0.55 + 0.45 * s * s;
        const hw = (cellW / 2) * swell;
        const hh = (cellH / 2) * swell;
        ctx.fillStyle = palette[(r * (cols + 4) + c) % palette.length];
        ctx.beginPath();
        ctx.moveTo(cx, cy - hh);
        ctx.lineTo(cx + hw, cy);
        ctx.lineTo(cx, cy + hh);
        ctx.lineTo(cx - hw, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

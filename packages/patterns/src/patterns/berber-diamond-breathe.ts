import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'diamonds',
    label: 'Diamonds Across',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * berber-diamond-breathe — a Berber lozenge lattice whose diamonds dilate and
 * contract about their own centres, the breathing phase-staggered along each
 * diagonal so the whole carpet seems to inhale and exhale in slow rolling waves.
 *
 * Motion: diamond half-size = base·(1 + amp·sin(phase − diag)) with single-cycle
 * phase, so the lattice at t=0 matches t=4s (seamless breathing).
 */
// scheme-mode: indexed — each diamond and its core take stepped fgColors
export const berberDiamondBreathe: PatternGenerator = {
  name: 'berber-diamond-breathe',
  displayName: 'Berber Diamond Breathe',
  description: 'A Berber lozenge lattice whose diamonds dilate and contract about their centres, phase-staggered along each diagonal so the carpet seems to inhale and exhale in slow rolling waves',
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
    const diamonds = Math.round(getParam(options, paramDefs, 'diamonds'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity scales the lattice density.
    const cols = Math.max(3, Math.floor(diamonds * granularity));
    const cellW = width / cols;
    const rows = Math.max(3, Math.round(height / cellW));
    const cellH = height / rows;

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = -1; r < rows + 3; r++) {
      if (r >= rows + 1) break;
      for (let c = -1; c < cols + 3; c++) {
        if (c >= cols + 1) break;
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.5) * cellH;
        const breathe = 0.5 + 0.5 * Math.sin(phase - (r + c) * 0.7);
        const hw = (cellW * 0.5) * (0.45 + 0.7 * breathe);
        const hh = (cellH * 0.5) * (0.45 + 0.7 * breathe);
        ctx.fillStyle = palette[wrapIndex(r + c, palette.length)];
        ctx.beginPath();
        ctx.moveTo(cx, cy - hh);
        ctx.lineTo(cx + hw, cy);
        ctx.lineTo(cx, cy + hh);
        ctx.lineTo(cx - hw, cy);
        ctx.closePath();
        ctx.fill();
        // Inner contrasting core, counter-breathing.
        const coreS = (Math.min(hw, hh)) * (1 - breathe) * 0.8;
        ctx.fillStyle = palette[wrapIndex(r + c + 2, palette.length)];
        ctx.beginPath();
        ctx.moveTo(cx, cy - coreS);
        ctx.lineTo(cx + coreS, cy);
        ctx.lineTo(cx, cy + coreS);
        ctx.lineTo(cx - coreS, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

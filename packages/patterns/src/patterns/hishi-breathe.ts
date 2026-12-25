import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Diamond Columns',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * hishi-breathe — the hishi (water-chestnut diamond) lattice, a heraldic
 * Japanese rhombus tiling. The nested diamonds "breathe": each diamond's inner
 * fill pulses in and out, rippling across the lattice.
 *
 * Motion: per-diamond scale `0.5+0.5·sin(phase − dist)` with single-cycle
 * phase, so the breathing at t=0 returns at t=4s — seamless.
 */
// scheme-mode: indexed — diamonds from fgColors, inner fill an accent
export const hishiBreathe: PatternGenerator = {
  name: 'hishi-breathe',
  displayName: 'Hishi Breathe',
  description: 'A water-chestnut hishi diamond lattice whose nested rhombi breathe in and out in a ripple that travels diagonally across the tiling',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cellW = width / cols;
    // Hishi diamonds are taller than wide — classic ~1:1.4 ratio.
    const cellH = cellW * 1.4 / granularity;
    const rows = Math.ceil(height / cellH) + 1;
    const accent = palette[palette.length > 1 ? 1 : 0];

    const phase = loopPhase(options.timeSec, 4, 1);

    function diamond(cx: number, cy: number, hw: number, hh: number): void {
      ctx.beginPath();
      ctx.moveTo(cx, cy - hh);
      ctx.lineTo(cx + hw, cy);
      ctx.lineTo(cx, cy + hh);
      ctx.lineTo(cx - hw, cy);
      ctx.closePath();
    }

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols + 1; c++) {
        const ox = (r % 2 === 0) ? 0 : cellW * 0.5;
        const cx = c * cellW + ox;
        const cy = r * cellH;
        const hw = cellW * 0.5;
        const hh = cellH * 0.5;
        const outer = lerpColor(palette[(r + c) % palette.length], bg, 0.15);
        ctx.fillStyle = outer;
        diamond(cx, cy, hw * 0.94, hh * 0.94);
        ctx.fill();
        // Breathing inner diamond.
        const br = 0.5 + 0.5 * Math.sin(phase - (r + c) * 0.7);
        const k = 0.25 + 0.5 * br;
        ctx.fillStyle = lerpColor(outer, accent, 0.5 + 0.4 * br);
        diamond(cx, cy, hw * 0.94 * k, hh * 0.94 * k);
        ctx.fill();
      }
    }
  },
};

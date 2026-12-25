import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'density',
    label: 'Plait Density',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'glowCycles',
    label: 'Glow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * plait-traveling-glow — a dense diagonal plaitwork of short interlaced bars
 * (the classic Insular manuscript fill) crossed by a diagonal band of light
 * that travels across the field, igniting each bar as it sweeps past.
 *
 * Motion: a diagonal highlight coordinate advances with the glow phase; bars
 * near the moving band brighten toward the glow color, so light streaks across
 * the weave. Integer glowCycles over 4s keep the sweep loop-seamless.
 */
// scheme-mode: indexed — plait bars use one fgColor, the glow lerps to another
export const plaitTravelingGlow: PatternGenerator = {
  name: 'plait-traveling-glow',
  displayName: 'Plait Traveling Glow',
  description: 'Dense diagonal Insular plaitwork crossed by a band of light that travels across the field, igniting each interlaced bar as it sweeps past',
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
    const density = Math.round(getParam(options, paramDefs, 'density'));
    const glowCycles = Math.round(getParam(options, paramDefs, 'glowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, glowCycles);
    const cell = Math.max(width, height) / Math.max(1, density * granularity);
    const bar = fgColors[0] ?? bg;
    const glowCol = fgColors[1 % fgColors.length] ?? bar;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const span = width + height;
    // Diagonal light front sweeps monotonically along the (x+y) axis and wraps
    // exactly once per glow cycle — a sawtooth, so t=0 ≡ t=4s but t=2 differs.
    const sweepTravel = span + cell * 4;
    const u = ((phase / (Math.PI * 2)) % 1 + 1) % 1;
    const front = u * sweepTravel - cell * 2;
    const bandW = cell * 1.6;

    ctx.lineCap = 'round';
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + cell / 2;
        const y = r * cell + cell / 2;
        const diag = x + y;
        const glow = Math.max(0, 1 - Math.abs(diag - front) / bandW);
        // lerpColor needs plain hex inputs; apply alpha to the blended result.
        ctx.strokeStyle = withAlpha(lerpColor(bar, glowCol, glow), 0.85 + glow * 0.15);
        ctx.lineWidth = Math.max(1.5, cell * (0.16 + glow * 0.1));
        // Two short interlaced bars per cell, slanted opposite ways = plait.
        const slant = ((r + c) % 2 === 0) ? 1 : -1;
        const half = cell * 0.36;
        ctx.beginPath();
        ctx.moveTo(x - half, y - half * slant);
        ctx.lineTo(x + half, y + half * slant);
        ctx.stroke();
      }
    }
  },
};

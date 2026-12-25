import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Circuit Cells',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 13,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * scanline-sweep-circuit — a static block-circuit grid over which a bright vertical
 * scanning bar sweeps left-to-right, lighting up whichever circuit cells it crosses.
 *
 * Motion: the sweep bar's x position advances by an integer number of full widths
 * over 4s (loopPhase), so the scan wraps seamlessly.
 */
// scheme-mode: indexed — dim circuit cells one fg, scan-lit cells another
export const scanlineSweepCircuit: PatternGenerator = {
  name: 'scanline-sweep-circuit',
  displayName: 'Scanline Sweep Circuit',
  description: 'A vertical scanning bar sweeps across a block-circuit grid, momentarily lighting each cell it passes as if probing the board column by column',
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

    const { width, height, rand } = options;
    const cells = Math.round(getParam(options, paramDefs, 'cells'));
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cellColor = palette[0];
    const litColor = palette[1 % palette.length];

    const cols = Math.max(3, Math.round(cells * granularity));
    const rows = Math.max(3, Math.round((cells * height) / width * granularity));
    const cellW = width / cols;
    const cellH = height / rows;

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    const sweepX = ((phase / (2 * Math.PI)) % 1) * width;
    const sweepW = width * 0.16;

    for (let row = 0; row < rows + 4; row++) {
      for (let col = 0; col < cols + 4; col++) {
        // rand: fixed per-cell block size + occupancy decision.
        const fill = rand();
        const occupied = rand() > 0.25;
        if (!occupied) continue;

        const x = col * cellW + cellW * 0.12;
        const y = row * cellH + cellH * 0.12;
        const w = cellW * (0.5 + 0.38 * fill);
        const h = cellH * 0.76;
        const cx = x + w / 2;

        // Distance of this cell's center to the sweep bar (wrapped).
        let d = Math.abs(cx - sweepX);
        d = Math.min(d, width - d);
        const lit = Math.max(0, 1 - d / sweepW);

        ctx.fillStyle = lit > 0
          ? withAlpha(litColor, 0.35 + 0.65 * lit)
          : withAlpha(cellColor, 0.45);
        ctx.fillRect(x, y, w, h);
      }
    }

    // The bright sweep bar itself.
    const grad = ctx.createLinearGradient(sweepX - sweepW, 0, sweepX + sweepW, 0);
    grad.addColorStop(0, withAlpha(litColor, 0));
    grad.addColorStop(0.5, withAlpha(litColor, 0.5));
    grad.addColorStop(1, withAlpha(litColor, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(sweepX - sweepW, 0, sweepW * 2, height);
  },
};

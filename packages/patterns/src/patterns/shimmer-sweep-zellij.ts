import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDensity',
    label: 'Tile Density',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 5,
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
 * shimmer-sweep-zellij — a zellij mosaic of interlocking square-and-octagon tiles
 * over which a soft diagonal band of glaze-light sweeps, briefly brightening each
 * tile it crosses like sun gliding over glazed terracotta.
 *
 * Motion: the shimmer band's diagonal position = phase, sweeping corner to corner
 * once per cycle and reseating at t=4s.
 */
// scheme-mode: indexed — tiles take fgColors; shimmer lerps toward white-ish next
export const shimmerSweepZellij: PatternGenerator = {
  name: 'shimmer-sweep-zellij',
  displayName: 'Shimmer Sweep Zellij',
  description: 'A zellij mosaic of octagons and squares over which a diagonal band of glaze-light glides, briefly brightening each tile it passes',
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
    const gridDensity = Math.round(getParam(options, paramDefs, 'gridDensity'));
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    const sweepPos = phase / (Math.PI * 2); // 0..1 diagonal position
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cell = Math.max(12, (Math.min(width, height) / gridDensity) / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const r = cell * 0.46;
    const n = palette.length;
    const pick = (i: number): string => palette[((i % n) + n) % n];

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < cols; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        const base = pick(gx + gy * 2);
        const glaze = pick(gx + gy * 2 + 1);

        // diagonal coordinate of this tile, normalized 0..1
        const diagU = ((cx + cy) / (width + height));
        let d = Math.abs(diagU - sweepPos);
        if (d > 0.5) d = 1 - d;
        const shimmer = Math.max(0, 1 - d * 5);

        ctx.fillStyle = lerpColor(base, glaze, shimmer * 0.85);
        // octagon tile
        ctx.beginPath();
        for (let s = 0; s < 8; s++) {
          const a = (s / 8) * Math.PI * 2 + Math.PI / 8;
          const x = cx + Math.cos(a) * r;
          const y = cy + Math.sin(a) * r;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();

        // small square in the gap, offset to the cell corner
        const sq = cell * 0.22 * (1 + shimmer * 0.4);
        ctx.fillStyle = lerpColor(glaze, base, 0.4);
        ctx.fillRect(cx + cell / 2 - sq / 2, cy + cell / 2 - sq / 2, sq, sq);
      }
    }
  },
};

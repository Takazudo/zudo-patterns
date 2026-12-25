import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'density',
    label: 'Rosette Density',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'shimmerCycles',
    label: 'Shimmer Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
    // Structural motion-rate choice — kept deterministic so the loop phase is stable.
  },
  granularityParam(),
];

/**
 * leopard-shimmer — a leopard pelt of broken-ring rosettes (a dark arc cluster
 * around a tawny centre) whose rings shimmer: each rosette's surrounding spots
 * brighten and dim in a wave sweeping diagonally across the pelt, as if light
 * were rippling over fur.
 *
 * Motion: per-rosette brightness = ½+½·sin(phase − (col+row)) sweeps a bright
 * band diagonally; the spots also rotate slightly with the band. Loop closes at
 * t=4s. rand fixes rosette jitter + the per-spot angular layout only.
 */
// scheme-mode: indexed — rosette arcs + centre take rotating fgColors per cell
export const leopardShimmer: PatternGenerator = {
  name: 'leopard-shimmer',
  displayName: 'Leopard Shimmer',
  description: 'A leopard pelt of broken-ring rosettes where a diagonal band of light sweeps across, brightening and rotating the spot clusters in turn',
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
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, shimmerCycles);

    // Granularity sizes the rosettes — coarser knob = larger, fewer spots.
    const cell = (width / density) * Math.min(1.5, granularity);
    const colsN = Math.max(1, Math.ceil(width / cell) + 1);
    const rowsN = Math.max(1, Math.ceil(height / cell) + 1);
    const ringR = cell * 0.34;
    const spotsPer = 6;

    let idx = 0;
    for (let r = -1; r < rowsN + 4; r++) {
      if (r >= rowsN) break;
      for (let c = -1; c < colsN + 4; c++) {
        if (c >= colsN) break;
        // Structural jitter (rand only) — fur spots aren't perfectly gridded.
        const jx = (options.rand() - 0.5) * cell * 0.4;
        const jy = (options.rand() - 0.5) * cell * 0.4;
        const baseAngle = options.rand() * Math.PI * 2;
        const cx = c * cell + cell * 0.5 + jx + ((r & 1) ? cell * 0.5 : 0);
        const cy = r * cell + cell * 0.5 + jy;

        // Diagonal light band sweeping across the pelt.
        const bright = 0.5 + 0.5 * Math.sin(phase - (c + r));
        const color = palette[idx % palette.length];
        const centerCol = palette[(idx + 1) % palette.length];

        // Tawny centre.
        ctx.globalAlpha = 0.5 + 0.5 * bright;
        ctx.fillStyle = centerCol;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR * 0.5, 0, Math.PI * 2);
        ctx.fill();

        // Broken ring of spots, rotating with the shimmer band.
        ctx.fillStyle = color;
        for (let s = 0; s < spotsPer; s++) {
          const a = baseAngle + (s / spotsPer) * Math.PI * 2 + bright * 0.5;
          const sx = cx + Math.cos(a) * ringR;
          const sy = cy + Math.sin(a) * ringR;
          const sr = ringR * (0.18 + 0.12 * bright);
          ctx.beginPath();
          ctx.ellipse(sx, sy, sr, sr * 0.7, a, 0, Math.PI * 2);
          ctx.fill();
        }
        idx++;
      }
    }
    ctx.globalAlpha = 1;
  },
};

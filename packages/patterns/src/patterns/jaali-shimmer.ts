import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lattice',
    label: 'Lattice Density',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'shimmerCycles',
    label: 'Shimmer Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * jaali-shimmer — a Mughal jaali (pierced stone lattice) of star-octagon
 * openings through which a diagonal wash of light passes: the lattice bars stay
 * fixed while a travelling brightness gradient sweeps across, as if sunlight
 * moved behind a carved marble screen.
 *
 * Motion: the diagonal light position is loopPhase-driven and wraps once per
 * loop; each lattice opening brightens as the light front crosses it, returning
 * to the start state at t=4s.
 */
// scheme-mode: indexed — lattice bars and openings take separate fgColors
export const jaaliShimmer: PatternGenerator = {
  name: 'jaali-shimmer',
  displayName: 'Jaali Shimmer',
  description: 'A pierced Mughal stone lattice of star-octagon openings lit by a diagonal wash of light that sweeps across like sun moving behind a carved marble screen',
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
    const lattice = Math.round(getParam(options, paramDefs, 'lattice'));
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.max(3, Math.round(lattice * granularity));
    const rows = cols;
    const cellW = width / cols;
    const cellH = height / rows;

    const phase = loopPhase(options.timeSec, 4, shimmerCycles);
    const span = width + height;
    const lightCenter = (phase / (Math.PI * 2)) * span;
    const lightWidth = span * 0.3;

    const barColor = palette[0];
    // +4 cells each axis so granularity scale-up always fills to corners.
    for (let gy = 0; gy < rows + 4; gy++) {
      for (let gx = 0; gx < cols + 4; gx++) {
        const x = gx * cellW;
        const y = gy * cellH;
        if (x > width || y > height) continue;
        // The opening — an inset octagon — fills with a palette colour.
        const openColor = palette[(gx + gy + 1) % palette.length];
        const diag = x + y;
        const d = Math.abs(diag - lightCenter);
        const lit = d < lightWidth ? 1 - d / lightWidth : 0;
        ctx.fillStyle = withAlpha(openColor, 0.35 + 0.65 * lit);
        const ins = Math.min(cellW, cellH) * 0.18;
        const x0 = x + ins;
        const y0 = y + ins;
        const w = cellW - ins * 2;
        const h = cellH - ins * 2;
        const c = Math.min(w, h) * 0.3;
        ctx.beginPath();
        ctx.moveTo(x0 + c, y0);
        ctx.lineTo(x0 + w - c, y0);
        ctx.lineTo(x0 + w, y0 + c);
        ctx.lineTo(x0 + w, y0 + h - c);
        ctx.lineTo(x0 + w - c, y0 + h);
        ctx.lineTo(x0 + c, y0 + h);
        ctx.lineTo(x0, y0 + h - c);
        ctx.lineTo(x0, y0 + c);
        ctx.closePath();
        ctx.fill();

        // Lattice bar highlight when the light front crosses this cell.
        if (lit > 0.5) {
          ctx.strokeStyle = withAlpha(barColor, lit - 0.5);
          ctx.lineWidth = 1;
          ctx.strokeRect(x0, y0, w, h);
        }
      }
    }
  },
};

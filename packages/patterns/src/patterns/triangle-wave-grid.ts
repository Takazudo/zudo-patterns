import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * triangle-wave-grid — a dense field of alternating up/down triangles whose
 * colors are driven by a sinusoidal wave that travels diagonally across the
 * grid, blending each triangle between two palette colors by its wave height.
 *
 * Motion: per-triangle blend factor = ½ + ½·sin(phase − diagonalPosition);
 * phase advances whole cycles over 4s, so the crest sweeps the grid and t=0 ≡ t=4s.
 */
// scheme-mode: indexed — triangles blend between two fgColors driven by the wave field
export const triangleWaveGrid: PatternGenerator = {
  name: 'triangle-wave-grid',
  displayName: 'Triangle Wave Grid',
  description: 'A field of interlocking triangles tinted by a sine wave that rolls diagonally across the grid, each triangle shifting color as the crest passes',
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
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, waveCycles);
    const cols = Math.max(3, Math.round(6 * granularity));
    const rows = Math.max(3, Math.round(6 * granularity));
    const cellW = width / cols;
    const cellH = height / rows;

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colA = palette[0];
    const colB = palette[palette.length > 1 ? 1 : 0];
    const colC = palette[palette.length > 2 ? 2 : 0];

    for (let r = 0; r < rows + 4; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const x = c * cellW;
        const y = r * cellH;
        const pos = (c + r) * 0.8;
        const w = 0.5 + 0.5 * Math.sin(phase - pos);

        // Two triangles per cell sharing the diagonal — up-left and down-right.
        ctx.fillStyle = lerpColor(colA, colB, w);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + cellW, y);
        ctx.lineTo(x, y + cellH);
        ctx.closePath();
        ctx.fill();

        const w2 = 0.5 + 0.5 * Math.sin(phase - pos - 0.6);
        ctx.fillStyle = lerpColor(colB, colC, w2);
        ctx.beginPath();
        ctx.moveTo(x + cellW, y);
        ctx.lineTo(x + cellW, y + cellH);
        ctx.lineTo(x, y + cellH);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

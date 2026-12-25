import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Triangle Rows',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * marching-triangles — rows of solid tribal triangles that march diagonally
 * across the field, alternate rows tramping the opposite way so the motifs
 * interlock and slide past one another in a steady procession.
 *
 * Motion: each row translates by a whole tile width across the 4s loop, so the
 * triangle grid at t=0 lands on the grid at t=4s (seamless march).
 */
// scheme-mode: indexed — each marching triangle takes the next fgColor
export const marchingTriangles: PatternGenerator = {
  name: 'marching-triangles',
  displayName: 'Marching Triangles',
  description: 'Rows of solid tribal triangles tramping diagonally across the field, alternate rows marching the opposite way so the interlocking motifs slide past one another in steady procession',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const rowH = height / rows;
    // Granularity controls triangles-per-row (their width).
    const triPerRow = Math.max(3, Math.floor(6 * granularity));
    const triW = width / triPerRow;

    // One full march = triW over the loop → seamless.
    const phase = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);

    for (let r = 0; r < rows + 4; r++) {
      if (r >= rows) break;
      const dir = r % 2 === 0 ? 1 : -1;
      const shift = dir * phase * triW;
      const y = r * rowH;
      for (let t = -2; t < triPerRow + 2; t++) {
        const x = (((t * triW + shift) % width) + width) % width - triW;
        const idx = (((t + r * 2) % palette.length) + palette.length) % palette.length;
        ctx.fillStyle = palette[idx];
        // Up- or down-pointing triangle depending on row parity.
        ctx.beginPath();
        if (r % 2 === 0) {
          ctx.moveTo(x, y + rowH);
          ctx.lineTo(x + triW * 0.5, y);
          ctx.lineTo(x + triW, y + rowH);
        } else {
          ctx.moveTo(x, y);
          ctx.lineTo(x + triW * 0.5, y + rowH);
          ctx.lineTo(x + triW, y);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * marching-triangle-rows — horizontal bands of pennant triangles that slide
 * sideways at a constant pace, alternating direction row by row so the rows
 * appear to march past one another like opposing conveyor belts.
 *
 * Motion: each row is offset by ±phase/(2π)·rowWidth depending on parity; the
 * slide equals exactly one tile width per cycle over 4s, so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — triangle pennants alternate fgColors along each marching row
export const marchingTriangleRows: PatternGenerator = {
  name: 'marching-triangle-rows',
  displayName: 'Marching Triangle Rows',
  description: 'Bands of pennant triangles sliding sideways at a steady pace, alternating direction each row so they march past one another like opposing belts',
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
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const rows = Math.max(2, Math.round(4 * granularity));
    const perRow = Math.max(3, Math.round(6 * granularity));
    const rowH = height / rows;
    const tileW = width / perRow;
    const slide = (phase / (2 * Math.PI)) * tileW;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    for (let r = 0; r < rows + 4; r++) {
      const dir = r % 2 === 0 ? 1 : -1;
      const y = r * rowH;
      const offset = ((dir * slide) % tileW) - tileW;
      for (let c = 0; c < perRow + 4; c++) {
        const x = c * tileW + offset;
        // Pennant triangle pointing down, base on the row's top edge.
        ctx.fillStyle = palette[(c + r) % palette.length];
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + tileW, y);
        ctx.lineTo(x + tileW / 2, y + rowH);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

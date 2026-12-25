import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 24,
    max: 120,
    step: 2,
    defaultValue: 54,
  },
  {
    type: 'slider',
    key: 'warpAmount',
    label: 'Warp Amount',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  granularityParam(),
];

/**
 * warping-lattice — a grid whose intersections are displaced by two crossed sine
 * waves, so the whole lattice ripples and wobbles like a sheet of mesh caught in
 * a breeze. Lines connect the displaced node positions, bending smoothly.
 *
 * Motion: the sine fields scroll by an integer number of cycles over the loop,
 * so the warp returns to its start (seamless).
 */
// scheme-mode: indexed — warped lattice strokes from fgColors
export const warpingLattice: PatternGenerator = {
  name: 'warping-lattice',
  displayName: 'Warping Lattice',
  description: 'A mesh of grid lines that ripples and wobbles as if a sheet of graph paper were billowing in a soft breeze',
  paramDefs,

  animatable: {
    defaultDurationMs: 6000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const warpAmount = getParam(options, paramDefs, 'warpAmount');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(10, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const lineColor = palette[0];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const amp = cell * warpAmount;

    const phase = loopPhase(options.timeSec, 6, 1);

    // Compute displaced node positions once.
    const nodeX: number[][] = [];
    const nodeY: number[][] = [];
    for (let r = -2; r < rows - 2; r++) {
      const rowX: number[] = [];
      const rowY: number[] = [];
      for (let c = -2; c < cols - 2; c++) {
        const baseX = c * cell + ox;
        const baseY = r * cell + oy;
        const dx = Math.sin(phase + r * 0.8 + c * 0.3) * amp;
        const dy = Math.cos(phase + c * 0.8 + r * 0.3) * amp;
        rowX.push(baseX + dx);
        rowY.push(baseY + dy);
      }
      nodeX.push(rowX);
      nodeY.push(rowY);
    }

    ctx.strokeStyle = withAlpha(lineColor, 0.8);
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';

    const rN = nodeX.length;
    const cN = nodeX[0]?.length ?? 0;

    // Horizontal poly-lines.
    for (let r = 0; r < rN; r++) {
      ctx.beginPath();
      ctx.moveTo(nodeX[r][0], nodeY[r][0]);
      for (let c = 1; c < cN; c++) ctx.lineTo(nodeX[r][c], nodeY[r][c]);
      ctx.stroke();
    }
    // Vertical poly-lines.
    for (let c = 0; c < cN; c++) {
      ctx.beginPath();
      ctx.moveTo(nodeX[0][c], nodeY[0][c]);
      for (let r = 1; r < rN; r++) ctx.lineTo(nodeX[r][c], nodeY[r][c]);
      ctx.stroke();
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'cellDensity',
    label: 'Cell Density',
    type: 'slider',
    min: 0.4,
    max: 1.6,
    step: 0.05,
    defaultValue: 1,
  },
  {
    key: 'membrane',
    label: 'Membrane Tint',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.15,
  },
  {
    key: 'nodeJitter',
    label: 'Node Jitter',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.35,
  },
  colorOffsetParam(),
];

/**
 * Dragonfly Wing — a veined cell mesh evoking the irregular polygonal venation
 * of an insect wing. A jittered grid of nodes is connected to its right/down
 * neighbours, and each quad cell is tinted faintly like a translucent membrane.
 */
// scheme-mode: semantic — bg + vein mesh + membrane tints from fg pool
export const dragonflyWing: PatternGenerator = {
  name: 'dragonfly-wing',
  displayName: 'Dragonfly Wing',
  description: 'Veined dragonfly-wing cell mesh of translucent panes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellDensity = getParam(options, paramDefs, 'cellDensity');
    const membrane = getParam(options, paramDefs, 'membrane');
    const nodeJitter = getParam(options, paramDefs, 'nodeJitter');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const noise = createNoise2D(rand);
    const veinColorIdx = Math.floor(rand() * fgColors.length);
    const veinColor = fgColors[(veinColorIdx + colorOffset) % fgColors.length];

    const cell = (Math.min(width, height) / 12) / (granularity * cellDensity);
    const step = Math.max(4, cell);
    const cols = Math.ceil(width / step) + 4;
    const rows = Math.ceil(height / step) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, step);

    // Precompute jittered node positions for a stable mesh.
    const jit = step * nodeJitter;
    const nodeX: number[][] = [];
    const nodeY: number[][] = [];
    for (let r = -2; r < rows; r++) {
      const rowX: number[] = [];
      const rowY: number[] = [];
      for (let c = -2; c < cols; c++) {
        const bx = c * step + ox;
        const by = r * step + oy;
        rowX.push(bx + noise(c * 0.6, r * 0.6) * jit);
        rowY.push(by + noise(c * 0.6 + 50, r * 0.6 + 50) * jit);
      }
      nodeX.push(rowX);
      nodeY.push(rowY);
    }

    const rowsN = nodeX.length;
    const colsN = nodeX[0].length;

    // Membrane fills first (painter's order behind veins).
    for (let ri = 0; ri < rowsN - 1; ri++) {
      for (let ci = 0; ci < colsN - 1; ci++) {
        const x0 = nodeX[ri][ci];
        const y0 = nodeY[ri][ci];
        if (x0 < -step || x0 > width + step || y0 < -step || y0 > height + step) continue;
        const tint = fgColors[(ri + ci + colorOffset) % fgColors.length];
        ctx.fillStyle = withAlpha(tint, membrane);
        ctx.beginPath();
        ctx.moveTo(nodeX[ri][ci], nodeY[ri][ci]);
        ctx.lineTo(nodeX[ri][ci + 1], nodeY[ri][ci + 1]);
        ctx.lineTo(nodeX[ri + 1][ci + 1], nodeY[ri + 1][ci + 1]);
        ctx.lineTo(nodeX[ri + 1][ci], nodeY[ri + 1][ci]);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Veins along the mesh edges.
    ctx.strokeStyle = withAlpha(veinColor, 0.9);
    ctx.lineWidth = Math.max(0.6, step * 0.05);
    ctx.lineCap = 'round';
    for (let ri = 0; ri < rowsN; ri++) {
      for (let ci = 0; ci < colsN; ci++) {
        const x0 = nodeX[ri][ci];
        const y0 = nodeY[ri][ci];
        if (x0 < -step || x0 > width + step || y0 < -step || y0 > height + step) continue;
        if (ci + 1 < colsN) {
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(nodeX[ri][ci + 1], nodeY[ri][ci + 1]);
          ctx.stroke();
        }
        if (ri + 1 < rowsN) {
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(nodeX[ri + 1][ci], nodeY[ri + 1][ci]);
          ctx.stroke();
        }
      }
    }
  },
};

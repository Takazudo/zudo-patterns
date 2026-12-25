import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 24,
    max: 130,
    step: 1,
    defaultValue: 60,
  },
  {
    // Radius fraction of the central hexagon vs the surrounding square/triangle ring.
    type: 'slider',
    key: 'hexFraction',
    label: 'Hex Fraction',
    min: 0.25,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.42,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Edge Width',
    min: 0,
    max: 4,
    step: 0.25,
    defaultValue: 1,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Rhombitrihexagonal mosaic (3.4.6.4) — the Archimedean tiling where hexagons,
 * squares and triangles meet: a hexagon ringed by alternating squares and
 * triangles. Rendered per hex-lattice cell with palette-colored prototiles.
 */
// scheme-mode: semantic
export const rhombitrihexagonalMosaic: PatternGenerator = {
  name: 'rhombitrihexagonal-mosaic',
  displayName: 'Rhombitrihexagonal Mosaic',
  description: 'Hexagons ringed by squares and triangles — the 3.4.6.4 tiling',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const hexFraction = getParam(options, paramDefs, 'hexFraction');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    const hexR = cellSize * hexFraction;
    const hw = cellSize * Math.sqrt(3) * 0.92;
    const vStep = cellSize * 1.6;
    const cols = Math.ceil(width / hw) + 4;
    const rows = Math.ceil(height / vStep) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * hw + (row % 2) * hw * 0.5;
        const cy = row * vStep;
        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) {
          rand();
          continue;
        }
        const pick = Math.floor(rand() * fgColors.length);
        // Central hexagon.
        const hpts: [number, number][] = [];
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 6;
          hpts.push([cx + hexR * Math.cos(a), cy + hexR * Math.sin(a)]);
        }
        ctx.beginPath();
        hpts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.closePath();
        ctx.fillStyle = fgColors[(pick + colorOffset) % fgColors.length];
        ctx.fill();
        if (lineWidth > 0) {
          ctx.strokeStyle = fgColors[(pick + colorOffset + 5) % fgColors.length];
          ctx.stroke();
        }
        // Squares on each hexagon edge.
        const sq = hexR * 0.95;
        for (let i = 0; i < 6; i++) {
          const [x1, y1] = hpts[i];
          const [x2, y2] = hpts[(i + 1) % 6];
          const ex = x2 - x1, ey = y2 - y1;
          const len = Math.hypot(ex, ey) || 1;
          const nx = -ey / len, ny = ex / len; // outward normal
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.lineTo(x2 + nx * sq, y2 + ny * sq);
          ctx.lineTo(x1 + nx * sq, y1 + ny * sq);
          ctx.closePath();
          ctx.fillStyle = fgColors[(pick + colorOffset + 1) % fgColors.length];
          ctx.fill();
          if (lineWidth > 0) ctx.stroke();
        }
        // Triangles between adjacent squares (at hexagon vertices).
        for (let i = 0; i < 6; i++) {
          const [vx, vy] = hpts[i];
          const [pvx, pvy] = hpts[(i + 5) % 6];
          const [nvx, nvy] = hpts[(i + 1) % 6];
          const dirx = (vx - cx), diry = (vy - cy);
          const dl = Math.hypot(dirx, diry) || 1;
          const ox = vx + (dirx / dl) * sq;
          const oy = vy + (diry / dl) * sq;
          // Square-corner anchors adjacent to this vertex.
          const e1x = -(vy - pvy), e1y = (vx - pvx);
          const l1 = Math.hypot(e1x, e1y) || 1;
          const e2x = -(nvy - vy), e2y = (nvx - vx);
          const l2 = Math.hypot(e2x, e2y) || 1;
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.lineTo(vx + (e1x / l1) * sq, vy + (e1y / l1) * sq);
          ctx.lineTo(vx + (e2x / l2) * sq, vy + (e2y / l2) * sq);
          ctx.closePath();
          ctx.fillStyle = fgColors[(pick + colorOffset + i + 2) % fgColors.length];
          ctx.fill();
          if (lineWidth > 0) ctx.stroke();
        }
      }
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 22,
    max: 130,
    step: 1,
    defaultValue: 58,
  },
  {
    // Length of the six star points relative to the inner hexagon radius.
    type: 'slider',
    key: 'pointLength',
    label: 'Point Length',
    min: 0.3,
    max: 1.1,
    step: 0.01,
    defaultValue: 0.7,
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
 * Hexagram star tessellation — six-pointed stars (Star of David / hexagram) packed
 * on a hexagonal lattice with rhombus/triangle interstices filling the gaps, a
 * star-polygon tiling. Star bodies and the connecting points are palette-colored
 * so the interlocking star field reads clearly.
 */
// scheme-mode: semantic
export const hexagramStarTessellation: PatternGenerator = {
  name: 'hexagram-star-tessellation',
  displayName: 'Hexagram Star Tessellation',
  description: 'Six-pointed stars packed on a hex lattice with triangle gaps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const pointLength = getParam(options, paramDefs, 'pointLength');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    const hexR = cellSize * 0.45;
    const hw = cellSize * Math.sqrt(3);
    const vStep = cellSize * 1.5;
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
        // Inner hexagon vertices.
        const hpts: [number, number][] = [];
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 6;
          hpts.push([cx + hexR * Math.cos(a), cy + hexR * Math.sin(a)]);
        }
        // Hexagram = hexagon body + six outward triangle points on each edge.
        const tipR = hexR * (1 + pointLength);
        // Draw the six star-point triangles first (back layer).
        for (let i = 0; i < 6; i++) {
          const [x1, y1] = hpts[i];
          const [x2, y2] = hpts[(i + 1) % 6];
          const mAng = (Math.PI / 3) * i; // edge-midpoint direction
          const tx = cx + tipR * Math.cos(mAng);
          const ty = cy + tipR * Math.sin(mAng);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.lineTo(tx, ty);
          ctx.closePath();
          ctx.fillStyle = fgColors[(pick + colorOffset + i + 1) % fgColors.length];
          ctx.fill();
          if (lineWidth > 0) {
            ctx.strokeStyle = fgColors[(pick + colorOffset + 6) % fgColors.length];
            ctx.stroke();
          }
        }
        // Hexagon body (front layer).
        ctx.beginPath();
        hpts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.closePath();
        ctx.fillStyle = fgColors[(pick + colorOffset) % fgColors.length];
        ctx.fill();
        if (lineWidth > 0) {
          ctx.strokeStyle = fgColors[(pick + colorOffset + 3) % fgColors.length];
          ctx.stroke();
        }
      }
    }
  },
};

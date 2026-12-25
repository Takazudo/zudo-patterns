import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'hexSize',
    label: 'Hex Size',
    min: 24,
    max: 130,
    step: 1,
    defaultValue: 58,
  },
  {
    // How much each hexagon corner is truncated into a triangle (0 = none).
    type: 'slider',
    key: 'truncation',
    label: 'Truncation',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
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
 * Truncated hexagonal tiling (3.12.12) — regular hexagons truncated at each
 * corner so dodecagons meet with small triangles filling the gaps. A classic
 * Archimedean tiling rendered on a hex lattice with palette-colored dodecagons
 * and contrasting triangles.
 */
// scheme-mode: semantic
export const truncatedHexagonalTiling: PatternGenerator = {
  name: 'truncated-hexagonal-tiling',
  displayName: 'Truncated Hexagonal Tiling',
  description: 'Dodecagons and triangles — the 3.12.12 Archimedean tiling',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const hexSize = getParam(options, paramDefs, 'hexSize') / granularity;
    const truncation = getParam(options, paramDefs, 'truncation');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    const hw = hexSize * Math.sqrt(3);
    const vStep = hexSize * 1.5;
    const cols = Math.ceil(width / hw) + 4;
    const rows = Math.ceil(height / vStep) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * hw + (row % 2) * hw * 0.5;
        const cy = row * vStep;
        if (cx < -hexSize || cx > width + hexSize || cy < -hexSize || cy > height + hexSize) {
          rand();
          continue;
        }
        const pick = Math.floor(rand() * fgColors.length);
        // Dodecagon: truncate each of the 6 hex corners into 2 vertices.
        const corners: [number, number][] = [];
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 6;
          corners.push([cx + hexSize * Math.cos(a), cy + hexSize * Math.sin(a)]);
        }
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const [x1, y1] = corners[i];
          const [x0, y0] = corners[(i + 5) % 6];
          const [x2, y2] = corners[(i + 1) % 6];
          const pAx = x1 + (x0 - x1) * truncation;
          const pAy = y1 + (y0 - y1) * truncation;
          const pBx = x1 + (x2 - x1) * truncation;
          const pBy = y1 + (y2 - y1) * truncation;
          if (i === 0) ctx.moveTo(pAx, pAy); else ctx.lineTo(pAx, pAy);
          ctx.lineTo(pBx, pBy);
        }
        ctx.closePath();
        ctx.fillStyle = fgColors[(pick + colorOffset) % fgColors.length];
        ctx.fill();
        if (lineWidth > 0) {
          ctx.strokeStyle = fgColors[(pick + colorOffset + 4) % fgColors.length];
          ctx.stroke();
        }
        // Triangular fillers at alternating corners.
        for (let i = 0; i < 6; i++) {
          const [x1, y1] = corners[i];
          const [x2, y2] = corners[(i + 1) % 6];
          const pBx = x1 + (x2 - x1) * truncation;
          const pBy = y1 + (y2 - y1) * truncation;
          const pNx = x2 + (x1 - x2) * truncation;
          const pNy = y2 + (y1 - y2) * truncation;
          const mx = (x1 + x2) / 2 + (cx - (x1 + x2) / 2) * (-0.15);
          const my = (y1 + y2) / 2 + (cy - (y1 + y2) / 2) * (-0.15);
          ctx.beginPath();
          ctx.moveTo(pBx, pBy);
          ctx.lineTo(pNx, pNy);
          ctx.lineTo(mx, my);
          ctx.closePath();
          ctx.fillStyle = fgColors[(pick + colorOffset + i + 1) % fgColors.length];
          ctx.fill();
          if (lineWidth > 0) ctx.stroke();
        }
      }
    }
  },
};

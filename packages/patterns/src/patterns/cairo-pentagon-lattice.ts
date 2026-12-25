import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 24,
    max: 140,
    step: 1,
    defaultValue: 64,
  },
  {
    // Pentagon "height" pinch — shifts the apex notch of each pentagon.
    type: 'slider',
    key: 'apex',
    label: 'Apex Pinch',
    min: 0.1,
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
 * Cairo pentagonal lattice — the classic Cairo tiling of congruent irregular
 * pentagons, four meeting around each vertex in a basketweave-like arrangement.
 * Each base cell holds four pentagons in pinwheel orientation, colored from the
 * palette.
 */
// scheme-mode: semantic
export const cairoPentagonLattice: PatternGenerator = {
  name: 'cairo-pentagon-lattice',
  displayName: 'Cairo Pentagon Lattice',
  description: 'Cairo tiling of congruent pentagons in pinwheel cells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const apex = getParam(options, paramDefs, 'apex');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;
    const h = cellSize * apex;

    // One pentagon pointing in +X direction, centered at (0,0), rotated by `rot`.
    const drawPent = (cx: number, cy: number, rot: number, color: string, stroke: string) => {
      const half = cellSize * 0.5;
      // Pentagon: base square half-edge + apex notch.
      const pts: [number, number][] = [
        [-half, -half],
        [half, -half],
        [half, half - h],
        [0, half + h],
        [-half, half - h],
      ];
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const [px, py] = pts[i];
        const rx = px * Math.cos(rot) - py * Math.sin(rot);
        const ry = px * Math.sin(rot) + py * Math.cos(rot);
        const x = cx + rx * 0.5;
        const y = cy + ry * 0.5;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (lineWidth > 0) {
        ctx.strokeStyle = stroke;
        ctx.stroke();
      }
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const bx = col * cellSize + ox;
        const by = row * cellSize + oy;
        if (bx < -cellSize || bx > width + cellSize || by < -cellSize || by > height + cellSize) {
          rand();
          continue;
        }
        const pick = Math.floor(rand() * fgColors.length);
        // Four pentagons in pinwheel orientation inside the cell.
        const q = cellSize * 0.25;
        for (let k = 0; k < 4; k++) {
          const rot = (k * Math.PI) / 2;
          const dx = Math.cos(rot + Math.PI / 4) * q;
          const dy = Math.sin(rot + Math.PI / 4) * q;
          drawPent(
            bx + cellSize * 0.5 + dx,
            by + cellSize * 0.5 + dy,
            rot,
            fgColors[(pick + colorOffset + k) % fgColors.length],
            fgColors[(pick + colorOffset + 5) % fgColors.length],
          );
        }
      }
    }
  },
};

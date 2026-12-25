import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Pulli Grid',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Sikku Line Weight',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Pulli Dot Size',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.12,
  },
];

/**
 * Sona Kolam Loops — South Indian sikku (knot) kolam: a single continuous looping
 * line woven diagonally around a square dot grid (pulli), forming interlocking
 * almond-shaped cells that never cross the dots. Each diagonal cell holds a
 * rounded loop drawn as two opposing arcs, the hallmark of a sona/sikku kolam
 * traced in rice flour at the doorstep at dawn.
 */
// scheme-mode: semantic — bg + kolam loop/dot colors from fg pool
export const sonaKolamLoops: PatternGenerator = {
  name: 'sona-kolam-loops',
  displayName: 'Sona Kolam Loops',
  description:
    'South Indian sikku kolam: continuous looping rice-flour lines woven diagonally around a pulli dot grid into interlocking almond-shaped loops',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const dotSize = getParam(options, paramDefs, 'dotSize');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const dotColor = fgColors[1 % fgColors.length];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;

    // Each cell holds a diagonally-oriented loop. The loop orientation alternates
    // on a checkerboard so adjacent loops interlock like a continuous sikku line.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell * 0.5;
        const cy = row * cell + oy + cell * 0.5;

        // Per-cell loop color rotation — consume rand() unconditionally.
        const tint = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const diagonal = ((row + col) & 1) === 0;
        const r = cell * 0.5;
        // Almond loop: two arcs bulging away from the cell diagonal.
        ctx.strokeStyle = withAlpha(fgColors[tint % fgColors.length], 0.85);
        ctx.beginPath();
        if (diagonal) {
          ctx.moveTo(cx - r, cy - r);
          ctx.quadraticCurveTo(cx + r, cy - r, cx + r, cy + r);
          ctx.moveTo(cx - r, cy - r);
          ctx.quadraticCurveTo(cx - r, cy + r, cx + r, cy + r);
        } else {
          ctx.moveTo(cx + r, cy - r);
          ctx.quadraticCurveTo(cx - r, cy - r, cx - r, cy + r);
          ctx.moveTo(cx + r, cy - r);
          ctx.quadraticCurveTo(cx + r, cy + r, cx - r, cy + r);
        }
        ctx.stroke();
      }
    }

    // Pulli dots sit at the grid intersections, untouched by the loops.
    if (dotSize > 0) {
      const dotR = Math.max(0.6, cell * dotSize);
      ctx.fillStyle = dotColor;
      for (let row = -2; row < rows; row++) {
        for (let col = -2; col < cols; col++) {
          const dx = col * cell + ox;
          const dy = row * cell + oy;
          if (dx < -cell || dx > width + cell || dy < -cell || dy > height + cell) continue;
          ctx.beginPath();
          ctx.arc(dx, dy, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.04,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    type: 'slider',
    key: 'loopWidth',
    label: 'Loop Line Width',
    min: 0.02,
    max: 0.16,
    step: 0.01,
    defaultValue: 0.07,
  },
  granularityParam(),
];

/**
 * Kolam Pulli Dots — South Indian kolam: a grid of dots (pulli) with
 * curved loops weaving diagonally between them. Each cell draws a pulli dot
 * and a quarter-arc loop, building the continuous interlaced kolam line.
 */
// scheme-mode: semantic — bg + dot/loop colors from fg pool
export const kolamPulliDots: PatternGenerator = {
  name: 'kolam-pulli-dots',
  displayName: 'Kolam Pulli Dots',
  description: 'Dotted grid with diagonal curved loops weaving between the dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const loopWidth = getParam(options, paramDefs, 'loopWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const dotR = cell * dotRadius;
    const lineColor = fgColors[0 % fgColors.length];
    ctx.lineWidth = Math.max(0.6, cell * loopWidth);
    ctx.lineCap = 'round';

    // Loops: quarter arcs centered at cell corners, alternating orientation.
    ctx.strokeStyle = lineColor;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          // still consume rand for stability
          rand();
          continue;
        }
        const flip = rand() > 0.5;
        const r = cell * 0.5;
        ctx.beginPath();
        if (flip) {
          ctx.arc(cx, cy, r, -Math.PI / 2, 0);
          ctx.arc(cx, cy, r, Math.PI / 2, Math.PI);
        } else {
          ctx.arc(cx, cy, r, 0, Math.PI / 2);
          ctx.arc(cx, cy, r, Math.PI, (3 * Math.PI) / 2);
        }
        ctx.stroke();
      }
    }

    // Pulli dots on the lattice points.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        const dotColor = fgColors[wrapIndex(row + col + 1, fgColors.length)];
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = withAlpha(lineColor, 0.5);
        ctx.lineWidth = Math.max(0.5, dotR * 0.3);
        ctx.stroke();
        ctx.lineWidth = Math.max(0.6, cell * loopWidth);
      }
    }
  },
};

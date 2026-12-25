import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 24,
    max: 140,
    step: 1,
    defaultValue: 60,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): multiplies cell size.
  granularityParam(),
  {
    key: 'fillRatio',
    label: 'Fill Ratio',
    type: 'slider',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
    advanced: true,
  },
  {
    key: 'shapeScale',
    label: 'Shape Scale',
    type: 'slider',
    min: 0.3,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.7,
    advanced: true,
  },
];

/**
 * primary-shapes — De Stijl style: a strict grid where each cell holds a
 * primary square, circle, or triangle (or stays empty), colored from the
 * foreground pool. Clean, flat geometric composition.
 */
// scheme-mode: semantic — bg + primary squares/circles/triangles from fg pool
export const primaryShapes: PatternGenerator = {
  name: 'primary-shapes',
  displayName: 'Primary Shapes',
  description: 'De Stijl primary squares, circles, and triangles on a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = getParam(options, paramDefs, 'cellSize') * granularity;
    const fillRatio = getParam(options, paramDefs, 'fillRatio');
    const shapeScale = getParam(options, paramDefs, 'shapeScale');

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const fill = rand();
        const kind = Math.floor(rand() * 3); // 0 square, 1 circle, 2 triangle
        const quarter = Math.floor(rand() * 4);
        const colorIdx = Math.floor(rand() * fgColors.length);

        const tx = col * cell;
        const ty = row * cell;

        if (fill > fillRatio) continue;
        if (tx > width || ty > height || tx + cell < 0 || ty + cell < 0) continue;

        const s = cell * shapeScale;
        ctx.fillStyle = fgColors[Math.min(colorIdx, fgColors.length - 1)];

        ctx.save();
        ctx.translate(tx + cell / 2, ty + cell / 2);
        ctx.rotate((quarter * Math.PI) / 2);

        switch (kind) {
          case 0: // square
            ctx.fillRect(-s / 2, -s / 2, s, s);
            break;
          case 1: // circle
            ctx.beginPath();
            ctx.arc(0, 0, s / 2, 0, Math.PI * 2);
            ctx.fill();
            break;
          default: // triangle
            ctx.beginPath();
            ctx.moveTo(0, -s / 2);
            ctx.lineTo(s * 0.43, s / 2);
            ctx.lineTo(-s * 0.43, s / 2);
            ctx.closePath();
            ctx.fill();
            break;
        }
        ctx.restore();
      }
    }
  },
};

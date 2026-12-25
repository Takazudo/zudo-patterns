import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 0.3,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales motif size.
  granularityParam(),
  {
    // Base shape size as fraction of cell size (memphis-shapes.ts:43).
    key: 'shapeSize',
    label: 'Shape Size',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
  },
  {
    // Position jitter amplitude as fraction of cell size (memphis-shapes.ts:50).
    key: 'scatter',
    label: 'Scatter',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
  {
    // Size wobble spread — how much per-shape size can vary (memphis-shapes.ts:52).
    // Shape size = shapeSize * (0.6 + rand() * sizeVariety).
    key: 'sizeVariety',
    label: 'Size Variety',
    type: 'slider',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
];

/**
 * Memphis-style scatter: a mix of primitive motifs — filled circle, triangle,
 * square, plus-cross, and short bars — scattered across a jittered grid, each
 * rotated and colored from the foreground pool.
 */
// scheme-mode: semantic — bg + mixed Memphis primitives from fg pool
export const memphisShapes: PatternGenerator = {
  name: 'memphis-shapes',
  displayName: 'Memphis Shapes',
  description: 'Mixed geometric primitives scattered in 1980s Memphis style',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const scatter = getParam(options, paramDefs, 'scatter');
    const sizeVariety = getParam(options, paramDefs, 'sizeVariety');

    const cell = (30 / Math.sqrt(density)) * granularity;
    const baseSize = cell * shapeSize;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * scatter;
        const jy = (rand() - 0.5) * cell * scatter;
        // Wobble min is fixed at 0.6; sizeVariety is the spread (was 0.8).
        const sizeWobble = 0.6 + rand() * sizeVariety;
        const rotation = rand() * Math.PI * 2;
        const shapeKind = Math.floor(rand() * 5); // 0..4
        const colorIdx = Math.floor(rand() * fgColors.length);

        const cx = col * cell + cell / 2 + jx;
        const cy = row * cell + cell / 2 + jy;
        const s = baseSize * sizeWobble;

        if (cx < -s || cx > width + s || cy < -s || cy > height + s) continue;
        if (s < 0.6) continue;

        ctx.fillStyle = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        ctx.strokeStyle = fgColors[Math.min(colorIdx, fgColors.length - 1)];

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rotation);

        switch (shapeKind) {
          case 0: // circle
            ctx.beginPath();
            ctx.arc(0, 0, s, 0, Math.PI * 2);
            ctx.fill();
            break;
          case 1: // triangle
            ctx.beginPath();
            ctx.moveTo(0, -s);
            ctx.lineTo(s * 0.87, s * 0.5);
            ctx.lineTo(-s * 0.87, s * 0.5);
            ctx.closePath();
            ctx.fill();
            break;
          case 2: // square
            ctx.fillRect(-s * 0.8, -s * 0.8, s * 1.6, s * 1.6);
            break;
          case 3: { // plus / cross
            const arm = s * 0.35;
            ctx.fillRect(-arm, -s, arm * 2, s * 2);
            ctx.fillRect(-s, -arm, s * 2, arm * 2);
            break;
          }
          default: { // short bar
            ctx.lineWidth = Math.max(1, s * 0.35);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(-s, 0);
            ctx.lineTo(s, 0);
            ctx.stroke();
            break;
          }
        }
        ctx.restore();
      }
    }
  },
};

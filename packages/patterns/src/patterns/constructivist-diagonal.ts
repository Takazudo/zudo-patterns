import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'bandCount',
    label: 'Band Count',
    type: 'slider',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'blockCount',
    label: 'Block Count',
    type: 'slider',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales band and block density.
  granularityParam(),
];

// scheme-mode: indexed
export const constructivistDiagonal: PatternGenerator = {
  name: 'constructivist-diagonal',
  displayName: 'Constructivist Diagonal',
  description: 'Bold red and black wedges, bars, and circles thrust on sharp diagonals like a Rodchenko poster, dynamic blocks slicing the field into agitprop geometry.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = Math.max(2, Math.round(getParam(options, paramDefs, 'bandCount') * granularity));
    const blockCount = Math.max(2, Math.round(getParam(options, paramDefs, 'blockCount') * granularity));

    const diag = Math.hypot(width, height);

    // Draw diagonal bands across canvas
    const bandWidth = diag / bandCount;
    // Angle: approximately 45 degrees, slight variation
    const angle = Math.PI / 4 + (rand() - 0.5) * 0.2;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    for (let b = 0; b < bandCount; b++) {
      const colorIdx = b % fgColors.length;
      const t0 = b * bandWidth - diag * 0.5;
      const t1 = t0 + bandWidth;

      // Draw a parallelogram band
      ctx.fillStyle = fgColors[colorIdx];
      ctx.beginPath();
      // Project band along diagonal direction
      const cx = width / 2;
      const cy = height / 2;
      ctx.moveTo(cx + t0 * cosA - diag * sinA, cy + t0 * sinA + diag * cosA);
      ctx.lineTo(cx + t1 * cosA - diag * sinA, cy + t1 * sinA + diag * cosA);
      ctx.lineTo(cx + t1 * cosA + diag * sinA, cy + t1 * sinA - diag * cosA);
      ctx.lineTo(cx + t0 * cosA + diag * sinA, cy + t0 * sinA - diag * cosA);
      ctx.closePath();
      ctx.fill();
    }

    // Draw wedges, bars, and circles on top
    const minDim = Math.min(width, height);
    for (let i = 0; i < blockCount; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const colorIdx = Math.floor(rand() * fgColors.length);
      const blockAngle = (rand() - 0.5) * Math.PI;
      const shapeType = Math.floor(rand() * 3); // 0=wedge, 1=bar, 2=circle
      const size = minDim * (0.08 + rand() * 0.15);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(blockAngle);
      ctx.fillStyle = fgColors[colorIdx];

      if (shapeType === 0) {
        // Wedge triangle
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(size, -size * 0.5);
        ctx.lineTo(size * 0.8, size * 0.6);
        ctx.closePath();
        ctx.fill();
      } else if (shapeType === 1) {
        // Bar
        const w = size * (1.5 + rand());
        const h = size * 0.3;
        ctx.fillRect(-w / 2, -h / 2, w, h);
      } else {
        // Circle
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.4, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  },
};

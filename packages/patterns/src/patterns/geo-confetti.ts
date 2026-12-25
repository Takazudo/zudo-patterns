import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 0.3,
    max: 3,
    step: 0.05,
    defaultValue: 1.2,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales confetti piece size.
  granularityParam(),
  {
    key: 'sizeVariety',
    label: 'Size Variety',
    type: 'slider',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.7,
    advanced: true,
  },
  // [hardcoded-const] Line stroke width was fixed at s * 0.3. Exposed to control line thickness.
  {
    key: 'strokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.05,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — rotates which fg colors fill the pieces.
  colorOffsetParam(),
];

/**
 * geo-confetti — scattered small geometric confetti: tiny triangles, circles,
 * squares, and short line segments strewn randomly across the canvas, each
 * rotated and colored from the foreground pool.
 */
// scheme-mode: semantic — bg + small geometric confetti from fg pool
export const geoConfetti: PatternGenerator = {
  name: 'geo-confetti',
  displayName: 'Geo Confetti',
  description: 'Scattered small geometric confetti pieces',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const sizeVariety = getParam(options, paramDefs, 'sizeVariety');
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const baseS = Math.min(width, height) * 0.035 * granularity;
    const count = Math.min(
      Math.floor(((width * height) / (baseS * baseS * 24)) * density),
      Math.floor((width * height) / 32),
    );

    ctx.lineCap = 'round';

    for (let i = 0; i < Math.max(count, 8); i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const rotation = rand() * Math.PI * 2;
      const kind = Math.floor(rand() * 4); // 0 tri, 1 circle, 2 square, 3 line
      const colorIdx = Math.floor(rand() * fgColors.length);
      const sizeWobble = 0.6 + rand() * sizeVariety;
      const s = baseS * sizeWobble;

      if (s < 0.5) continue;

      const color = fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)];
      ctx.fillStyle = color;
      ctx.strokeStyle = color;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rotation);

      switch (kind) {
        case 0: // triangle
          ctx.beginPath();
          ctx.moveTo(0, -s);
          ctx.lineTo(s * 0.87, s * 0.5);
          ctx.lineTo(-s * 0.87, s * 0.5);
          ctx.closePath();
          ctx.fill();
          break;
        case 1: // circle
          ctx.beginPath();
          ctx.arc(0, 0, s * 0.7, 0, Math.PI * 2);
          ctx.fill();
          break;
        case 2: // square
          ctx.fillRect(-s * 0.7, -s * 0.7, s * 1.4, s * 1.4);
          break;
        default: // line segment
          ctx.lineWidth = Math.max(1, s * strokeWidth);
          ctx.beginPath();
          ctx.moveTo(-s, 0);
          ctx.lineTo(s, 0);
          ctx.stroke();
          break;
      }
      ctx.restore();
    }
  },
};

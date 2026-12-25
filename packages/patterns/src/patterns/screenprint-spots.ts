import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shapeCount',
    label: 'Shape Count',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'shapeScale',
    label: 'Shape Scale',
    min: 0.1,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  granularityParam(),
];

// scheme-mode: indexed
export const screenprintSpots: PatternGenerator = {
  name: 'screenprint-spots',
  displayName: 'Screenprint Spot Overlay',
  description: 'Flat screenprinted spot-colour shapes overprinting where they overlap into a third multiply tone, the bold layered poster look of silkscreen ink.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const shapeCount = Math.round(getParam(options, paramDefs, 'shapeCount'));
    const shapeScale = getParam(options, paramDefs, 'shapeScale');

    const minDim = Math.min(width, height);
    const maxRadius = (minDim * shapeScale) / granularity;

    ctx.globalCompositeOperation = 'multiply';

    for (let i = 0; i < shapeCount; i++) {
      // Unconditionally consume rand() for all shape params
      const cx = rand() * width;
      const cy = rand() * height;
      const rx = maxRadius * (0.5 + rand() * 0.5);
      const ry = maxRadius * (0.5 + rand() * 0.5);
      const colorIdx = Math.floor(rand() * fgColors.length);
      const shapeType = Math.floor(rand() * 3); // 0=ellipse, 1=rect, 2=diamond

      const color = fgColors[colorIdx % fgColors.length];
      const [r, g, b] = hexToRgb(color);
      ctx.fillStyle = `rgba(${r},${g},${b},0.85)`;

      ctx.beginPath();
      if (shapeType === 0) {
        // Ellipse
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      } else if (shapeType === 1) {
        // Rectangle
        ctx.rect(cx - rx, cy - ry, rx * 2, ry * 2);
      } else {
        // Diamond
        ctx.moveTo(cx, cy - ry);
        ctx.lineTo(cx + rx, cy);
        ctx.lineTo(cx, cy + ry);
        ctx.lineTo(cx - rx, cy);
        ctx.closePath();
      }
      ctx.fill();
    }

    ctx.globalCompositeOperation = 'source-over';
  },
};

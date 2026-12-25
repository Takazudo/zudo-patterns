import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'baseCount',
    label: 'Shape Count',
    type: 'slider',
    min: 3,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'sizeScale',
    label: 'Shape Size',
    type: 'slider',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): multiplies shape count.
  granularityParam(),
];

// scheme-mode: indexed
export const suprematistFloat: PatternGenerator = {
  name: 'suprematist-float',
  displayName: 'Suprematist Float',
  description: 'Geometric planes — bars, discs, and tilted quadrilaterals — floating free on a white void in dynamic diagonal tension, in the spirit of Malevich Suprematism.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCount = getParam(options, paramDefs, 'baseCount');
    const sizeScale = getParam(options, paramDefs, 'sizeScale');

    const count = Math.max(3, Math.round(baseCount * granularity));
    const minDim = Math.min(width, height);

    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const angle = (rand() - 0.5) * Math.PI; // diagonal tilt
      const colorIdx = Math.floor(rand() * fgColors.length);
      const shapeType = Math.floor(rand() * 3); // 0=bar, 1=disc, 2=quad
      const size = minDim * sizeScale * (0.5 + rand() * 1.0);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.fillStyle = fgColors[colorIdx];

      if (shapeType === 0) {
        // Bar: elongated rectangle
        const w = size * (1.5 + rand() * 2);
        const h = size * (0.2 + rand() * 0.3);
        ctx.fillRect(-w / 2, -h / 2, w, h);
      } else if (shapeType === 1) {
        // Disc
        const r = size * (0.3 + rand() * 0.4);
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Tilted quadrilateral (parallelogram)
        const w = size * (0.6 + rand() * 0.8);
        const h = size * (0.3 + rand() * 0.4);
        const skew = (rand() - 0.5) * w * 0.4;
        ctx.beginPath();
        ctx.moveTo(-w / 2 + skew, -h / 2);
        ctx.lineTo(w / 2 + skew, -h / 2);
        ctx.lineTo(w / 2 - skew, h / 2);
        ctx.lineTo(-w / 2 - skew, h / 2);
        ctx.closePath();
        ctx.fill();
      }

      ctx.restore();
    }
  },
};

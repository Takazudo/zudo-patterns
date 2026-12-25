import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'combSpacing',
    label: 'Comb Spacing',
    min: 20,
    max: 120,
    step: 4,
    defaultValue: 50,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: minimal-2
export const conchoidComb: PatternGenerator = {
  name: 'conchoid-comb',
  displayName: 'Conchoid Comb',
  description:
    'Shell-curve conchoids of Nicomedes ranged in a comb, each branch a line offset by a fixed distance along rays from a pole, looping or cusping by parameter.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const combSpacingParam = getParam(options, paramDefs, 'combSpacing');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const spacing = combSpacingParam / granularity;
    const rows = Math.ceil(height / spacing) + 4;
    const steps = 200;

    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      const poleY = row * spacing + spacing / 2;

      if (poleY < -spacing * 2 || poleY > height + spacing * 2) continue;

      // Conchoid of Nicomedes: in polar form r = a/cos(theta) +/- b
      // Parametric: x = a + b*cos(t), y = a*tan(t) + b*sin(t)  (around pole)
      // where a = distance from pole to directrix, b = offset distance
      // We draw both branches (+b and -b)
      const a = spacing * 0.15;
      const b = spacing * 0.35;

      // t ranges from -pi/2+eps to pi/2-eps to avoid tan singularity
      const tMax = Math.PI / 2 - 0.05;

      for (let branch = 0; branch < 2; branch++) {
        const sign = branch === 0 ? 1 : -1;
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const t = -tMax + (i / steps) * tMax * 2;
          const cosT = Math.cos(t);
          const tanT = Math.tan(t);
          if (Math.abs(cosT) < 0.01) continue;
          const x = a / cosT + sign * b * cosT;
          const y = a * tanT + sign * b * Math.sin(t);
          // Map to canvas: pole at center of row, x along horizontal
          const px = width / 2 + x;
          const py = poleY + y;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'layerCount',
    label: 'Lace Layers',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1,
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

// scheme-mode: semantic
export const hypotrochoidLace: PatternGenerator = {
  name: 'hypotrochoid-lace',
  displayName: 'Hypotrochoid Lace',
  description:
    'Looping spirograph-style traces from a pen offset inside a rolling inner circle, layered into a delicate overlapping lacework of star-knot curves.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const layerCount = Math.round(getParam(options, paramDefs, 'layerCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cx = width / 2;
    const cy = height / 2;
    const R = (Math.min(width, height) * 0.45) / granularity;

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    // Fixed integer ratios for hypotrochoid: r divides R to close the curve
    const ratios = [3, 4, 5, 6, 7, 8, 9, 10];
    const steps = 600;

    for (let layer = 0; layer < layerCount; layer++) {
      const phaseShift = (layer / layerCount) * Math.PI * 0.5;
      const rDivisor = ratios[layer % ratios.length];
      const r = R / rDivisor;
      const d = r * (0.4 + layer * 0.1);
      const Rr = R - r;
      const ratio = Rr / r;
      // Number of full periods needed to close: rDivisor revolutions of outer angle
      const totalAngle = Math.PI * 2 * rDivisor;

      const colorIdx = layer % fgColors.length;
      ctx.strokeStyle = withAlpha(fgColors[colorIdx], 0.7);

      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * totalAngle + phaseShift;
        const x = cx + Rr * Math.cos(t) + d * Math.cos(ratio * t);
        const y = cy + Rr * Math.sin(t) - d * Math.sin(ratio * t);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }
  },
};

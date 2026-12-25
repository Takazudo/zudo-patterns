import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'spacing',
    label: 'Arm Spacing',
    type: 'slider',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    key: 'dotRatio',
    label: 'Dot Size',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.28,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Dot Spiral — dots placed along an Archimedean spiral that winds outward
 * from the canvas center, with even arc-length spacing between dots.
 */
// scheme-mode: semantic
export const dotSpiral: PatternGenerator = {
  name: 'dot-spiral',
  displayName: 'Dot Spiral',
  description: 'Dots arranged along an Archimedean spiral winding from center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseSpacing = getParam(options, paramDefs, 'spacing');
    const dotRatio = getParam(options, paramDefs, 'dotRatio');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const spacing = baseSpacing / granularity;

    const cx0 = width / 2;
    const cy0 = height / 2;
    const maxR = Math.sqrt(cx0 * cx0 + cy0 * cy0) + spacing * 2;

    // Archimedean spiral r = b * theta. Choose b so consecutive arms are
    // `spacing` apart: arm gap = 2*pi*b => b = spacing / (2*pi).
    // Clamp to a small positive floor so spacing modulated toward 0 can't
    // push b near zero and cause ~maxDots iterations before r exceeds maxR.
    const b = Math.max(0.5, spacing / (2 * Math.PI));
    const dotRadius = Math.max(0.5, spacing * dotRatio);

    let theta = 0;
    let index = 0;
    const maxDots = Math.floor(width * height);
    while (true) {
      const r = b * theta;
      if (r > maxR) break;
      if (index > maxDots) break;

      const x = cx0 + r * Math.cos(theta);
      const y = cy0 + r * Math.sin(theta);

      if (x > -dotRadius && x < width + dotRadius && y > -dotRadius && y < height + dotRadius) {
        ctx.fillStyle = fgColors[(index + colorOffset) % fgColors.length];
        ctx.beginPath();
        ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }

      // Advance theta so the next dot is ~`spacing` further along the arc.
      // Arc-length element ds ≈ b * sqrt(1+theta^2) dtheta; step to keep ds≈spacing.
      const ds = b * Math.sqrt(1 + theta * theta);
      const dTheta = ds > 0 ? spacing / ds : 0.5;
      theta += Math.max(0.02, dTheta);
      index++;
    }
  },
};

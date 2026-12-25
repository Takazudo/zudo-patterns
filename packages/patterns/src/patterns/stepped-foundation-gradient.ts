import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'steps',
    label: 'Step Count',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'angle',
    label: 'Angle',
    min: 0,
    max: 360,
    step: 1,
    defaultValue: 90,
  },
  // Granularity scales the number of posterized steps (A-type: drives count).
  granularityParam({ label: 'Step Granularity' }),
];

/**
 * Stepped (posterized) gradient — a directional ramp quantized into a small
 * number of flat color bands, the banded look of a posterized gradient.
 * Distinct from the smooth linear wash: hard edges between each step.
 */
// scheme-mode: semantic — two fg endpoints quantized into N flat bands
export const steppedFoundationGradient: PatternGenerator = {
  name: 'stepped-foundation-gradient',
  displayName: 'Stepped Foundation Gradient',
  description: 'Directional ramp quantized into flat posterized bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const baseSteps = Math.max(2, Math.round(getParam(options, paramDefs, 'steps')));
    const angle = getParam(options, paramDefs, 'angle');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Endpoints; consume rand() unconditionally.
    const startIdx = Math.floor(rand() * fgColors.length);
    const endIdx = Math.floor(rand() * fgColors.length);
    const startColor = fgColors[startIdx % fgColors.length];
    const endColor = fgColors[(endIdx + 1) % fgColors.length];

    // Granularity scales the step count.
    const steps = Math.max(2, Math.round(baseSteps * granularity));

    const rad = (angle * Math.PI) / 180;
    const diag = Math.sqrt(width * width + height * height);
    const bandW = diag / steps;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(rad);
    for (let i = 0; i < steps; i++) {
      // Quantized t at the band's center.
      const t = steps === 1 ? 0 : i / (steps - 1);
      ctx.fillStyle = lerpColor(startColor, endColor, t);
      const x = -diag / 2 + i * bandW;
      ctx.fillRect(x, -diag / 2, bandW + 1.5, diag);
    }
    ctx.restore();
  },
};

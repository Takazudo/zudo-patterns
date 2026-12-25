import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'angle',
    label: 'Angle',
    min: 0,
    max: 360,
    step: 1,
    defaultValue: 45,
  },
  {
    type: 'slider',
    key: 'midpoint',
    label: 'Midpoint Bias',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.5,
  },
  // Granularity scales the number of gradient bands (smoothness of the wash).
  granularityParam({ label: 'Band Granularity' }),
];

/**
 * Linear/diagonal gradient wash — a clean directional sweep from one
 * foreground color to another across an arbitrary angle. A Foundations
 * background: no texture, just a smooth tonal ramp.
 */
// scheme-mode: semantic — bg base + two fg endpoints from palette
export const linearGradientWash: PatternGenerator = {
  name: 'linear-gradient-wash',
  displayName: 'Linear Gradient Wash',
  description: 'Smooth directional gradient between two palette colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const angle = getParam(options, paramDefs, 'angle');
    const midpoint = getParam(options, paramDefs, 'midpoint');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Pick two distinct endpoints; consume rand() unconditionally.
    const startIdx = Math.floor(rand() * fgColors.length);
    const endIdx = Math.floor(rand() * fgColors.length);
    const startColor = fgColors[startIdx % fgColors.length];
    const endColor = fgColors[(endIdx + 1) % fgColors.length];

    const rad = (angle * Math.PI) / 180;

    // Band count scaled by granularity — more bands = smoother ramp.
    const bands = Math.max(8, Math.round(64 * granularity));

    // Draw banded strips perpendicular to the gradient axis in a rotated frame.
    // The diagonal guarantees full coverage at any angle.
    const diag = Math.sqrt(width * width + height * height);
    const bandW = diag / bands;
    const biasExp = Math.log(midpoint) / Math.log(0.5);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(rad);
    for (let i = 0; i < bands; i++) {
      const t0 = i / (bands - 1);
      // Apply midpoint bias via a symmetric power curve.
      const t = t0 < 0.5
        ? Math.pow(t0 * 2, biasExp) / 2
        : 1 - Math.pow((1 - t0) * 2, biasExp) / 2;
      ctx.fillStyle = lerpColor(startColor, endColor, t);
      const x = -diag / 2 + i * bandW;
      ctx.fillRect(x, -diag / 2, bandW + 1.5, diag);
    }
    ctx.restore();
  },
};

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
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'midShift',
    label: 'Neutral Midpoint',
    min: 0.2,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.5,
  },
  // Granularity scales the number of gradient bands (smoothness).
  granularityParam({ label: 'Band Granularity' }),
];

/**
 * Color-temperature gradient — a directional sweep that travels from a "warm"
 * palette color through a neutral midpoint to a "cool" one, mimicking a
 * white-balance / temperature ramp. Three-stop blend distinguishes it from a
 * plain two-color linear wash.
 */
// scheme-mode: semantic — warm → neutral → cool fg tones from palette
export const colorTempFoundationGradient: PatternGenerator = {
  name: 'color-temp-foundation-gradient',
  displayName: 'Color Temperature Gradient',
  description: 'Warm-to-cool directional ramp through a neutral midpoint',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const angle = getParam(options, paramDefs, 'angle');
    const midShift = getParam(options, paramDefs, 'midShift');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Warm, neutral, cool stops; consume rand() unconditionally.
    const warmIdx = Math.floor(rand() * fgColors.length);
    const neutralIdx = Math.floor(rand() * fgColors.length);
    const coolIdx = Math.floor(rand() * fgColors.length);
    const warm = fgColors[warmIdx % fgColors.length];
    const neutral = fgColors[(neutralIdx + 1) % fgColors.length];
    const cool = fgColors[(coolIdx + 2) % fgColors.length];

    const rad = (angle * Math.PI) / 180;
    const bands = Math.max(8, Math.round(64 * granularity));
    const diag = Math.sqrt(width * width + height * height);
    const bandW = diag / bands;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(rad);
    for (let i = 0; i < bands; i++) {
      const t = i / (bands - 1);
      // Three-stop blend with the neutral pinned at `midShift`.
      let color: string;
      if (t < midShift) {
        color = lerpColor(warm, neutral, t / midShift);
      } else {
        color = lerpColor(neutral, cool, (t - midShift) / (1 - midShift));
      }
      ctx.fillStyle = color;
      const x = -diag / 2 + i * bandW;
      ctx.fillRect(x, -diag / 2, bandW + 1.5, diag);
    }
    ctx.restore();
  },
};

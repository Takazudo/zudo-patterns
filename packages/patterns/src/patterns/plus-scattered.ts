import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 0.3,
    max: 2.0,
    step: 0.1,
    defaultValue: 1.0,
  },
  {
    // Scales the rotation jitter bound: 1.0 = full ±22.5°, 0 = no rotation.
    key: 'rotationJitter',
    label: 'Rotation Jitter',
    type: 'slider',
    min: 0,
    max: 1.0,
    step: 0.05,
    defaultValue: 1.0,
    advanced: true,
  },
  {
    // Stroke width as a fraction of arm length — controls how thick each plus arm is.
    key: 'plusStrokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.05,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.2,
    advanced: true,
  },
];

/**
 * Plus-scattered — randomly placed and slightly-rotated plus signs scattered
 * across the canvas. Count scales with area so the pattern stays non-empty at 64×64.
 */
// scheme-mode: semantic
export const plusScattered: PatternGenerator = {
  name: 'plus-scattered',
  displayName: 'Plus Scattered',
  description: 'Randomly placed plus signs scattered across the canvas with slight rotation',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const g = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const rotationJitter = getParam(options, paramDefs, 'rotationJitter');
    const plusStrokeWidthFrac = getParam(options, paramDefs, 'plusStrokeWidth');

    // Base arm length: ~1/16th of long edge at g=1; coarser as g rises
    const armLen = (Math.max(width, height) / 16) * g;
    const strokeW = Math.max(1, armLen * plusStrokeWidthFrac);

    // Count scales with area (divided by cell area) so 64×64 always has ≥10 marks
    const baseCount = Math.round((width * height) / (armLen * armLen * 8) * density);
    const count = Math.max(12, baseCount);

    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';

    for (let i = 0; i < count; i++) {
      // Unconditional rand() calls: x, y, rotation, color index
      const px = rand() * width;
      const py = rand() * height;
      const rot = (rand() - 0.5) * (Math.PI / 4) * rotationJitter; // ±22.5° scaled by jitter
      const colorIdx = Math.floor(rand() * fgColors.length);

      ctx.strokeStyle = fgColors[colorIdx];
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(rot);

      // Horizontal arm
      ctx.beginPath();
      ctx.moveTo(-armLen, 0);
      ctx.lineTo(armLen, 0);
      ctx.stroke();

      // Vertical arm
      ctx.beginPath();
      ctx.moveTo(0, -armLen);
      ctx.lineTo(0, armLen);
      ctx.stroke();

      ctx.restore();
    }
  },
};

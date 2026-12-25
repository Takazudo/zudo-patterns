import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base star density (stars per ~10k px², scaled by granularity²).
  {
    type: 'slider',
    key: 'density',
    label: 'Density',
    min: 0.2,
    max: 4,
    step: 0.1,
    defaultValue: 1.4,
  },
  // Maximum star glow radius in px.
  {
    type: 'slider',
    key: 'starSize',
    label: 'Star Size',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  // Fraction of stars that get a cross-shaped sparkle flare.
  {
    type: 'slider',
    key: 'sparkle',
    label: 'Sparkle',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.3,
  },
  // B-type granularity — folds into star count (count-based: density * g²).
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

/**
 * Starfield Scatter Glow (static) — scattered glowing stars with sparkle flares.
 *
 * Stars are placed at random positions, each a radial-gradient glow dot; a
 * configurable fraction get a four-point cross sparkle. Count scales with
 * granularity² (count-based granularity) and is capped by canvas area so the
 * draw work stays bounded by width*height. Shuffled fg colors over a dark sky.
 */
// scheme-mode: semantic — star glow colors from fg pool over dark bg
export const starfieldScatterGlow: PatternGenerator = {
  name: 'starfield-scatter-glow',
  displayName: 'Starfield Scatter Glow',
  description: 'Scattered glowing stars with cross sparkle flares over deep space',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const starSize = getParam(options, paramDefs, 'starSize');
    const sparkle = getParam(options, paramDefs, 'sparkle');
    const granularity = getParam(options, paramDefs, 'granularity');

    const area = width * height;
    const rawCount = Math.floor((area / 10000) * density * granularity * granularity);
    // Bound to canvas area so per-pixel work never explodes.
    const count = Math.max(1, Math.min(rawCount, area));

    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < count; i++) {
      // Per-star placement, size, brightness, sparkle roll, color — all unconditional.
      const x = rand() * width;
      const y = rand() * height;
      const r = starSize * (0.3 + rand() * 0.7);
      const bright = 0.4 + rand() * 0.6;
      const flareRoll = rand();
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, withAlpha(color, bright));
      grad.addColorStop(1, withAlpha(color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();

      if (flareRoll < sparkle) {
        const len = r * 3;
        ctx.strokeStyle = withAlpha(color, bright * 0.6);
        ctx.lineWidth = Math.max(0.5, r * 0.18);
        ctx.beginPath();
        ctx.moveTo(x - len, y);
        ctx.lineTo(x + len, y);
        ctx.moveTo(x, y - len);
        ctx.lineTo(x, y + len);
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  },
};

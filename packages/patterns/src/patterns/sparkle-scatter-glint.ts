import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'density',
    label: 'Sparkle Density',
    min: 20,
    max: 200,
    step: 5,
    defaultValue: 90,
  },
  {
    type: 'slider',
    key: 'sizeVariation',
    label: 'Size Variation',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Sparkle scatter — randomly scattered four-point glints/sparkles.
 * Each sparkle is a thin diagonal-free four-point star (a glint) with
 * size jitter. Count scales with granularity²; at least one sparkle is
 * always drawn so the canvas is never empty.
 */
// scheme-mode: semantic — bg + sparkle fills from fg pool
export const sparkleScatterGlint: PatternGenerator = {
  name: 'sparkle-scatter-glint',
  displayName: 'Sparkle Scatter Glint',
  description: 'Randomly scattered four-point glints with size variation',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const sizeVariation = getParam(options, paramDefs, 'sizeVariation');
    const granularity = getParam(options, paramDefs, 'granularity');

    // count-based: multiply by granularity², always at least one sparkle
    const count = Math.max(1, Math.floor(density * granularity * granularity));
    const base = (Math.min(width, height) / 22) * granularity;

    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const colorIndex = Math.floor(rand() * fgColors.length);
      const sz = base * (1 - sizeVariation * 0.5 + rand() * sizeVariation);
      const inner = sz * 0.22;

      ctx.fillStyle = fgColors[colorIndex % fgColors.length];
      ctx.beginPath();
      // four-point glint: long outer points at N/E/S/W, short inner between
      for (let p = 0; p < 8; p++) {
        const r = p % 2 === 0 ? sz : inner;
        const ang = (p * Math.PI) / 4;
        const px = x + Math.cos(ang) * r;
        const py = y + Math.sin(ang) * r;
        if (p === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};

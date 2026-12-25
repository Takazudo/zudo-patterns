import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'chipCount',
    label: 'Chip Count',
    min: 40,
    max: 300,
    step: 10,
    defaultValue: 130,
  },
  {
    type: 'slider',
    key: 'chipSize',
    label: 'Chip Size',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
];

/**
 * Terrazzo retro chips — irregular angular polygon chips scattered densely over a
 * solid ground, the classic mid-century terrazzo flooring look. Each chip is a
 * small randomized 4–6 sided polygon at a random tilt in a clashing retro color.
 */
// scheme-mode: semantic — bg ground + chips from fg pool
export const terrazzoRetroChips: PatternGenerator = {
  name: 'terrazzo-retro-chips',
  displayName: 'Terrazzo Retro Chips',
  description: 'Densely scattered angular terrazzo chips on a solid ground',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const chipCount = getParam(options, paramDefs, 'chipCount');
    const chipSize = getParam(options, paramDefs, 'chipSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const size = chipSize * granularity;
    const count = Math.max(1, Math.floor(chipCount * granularity));

    for (let i = 0; i < count; i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const tilt = rand() * Math.PI * 2;
      const sides = 4 + Math.floor(rand() * 3);
      const colorIdx = Math.floor(rand() * fgColors.length);
      const baseR = size * (0.5 + rand() * 0.9);

      ctx.fillStyle = fgColors[colorIdx % fgColors.length];
      ctx.beginPath();
      for (let s = 0; s < sides; s++) {
        // jitter each vertex radius/angle for an irregular chip silhouette
        const wob = 0.6 + rand() * 0.6;
        const a = tilt + (s / sides) * Math.PI * 2;
        const r = baseR * wob;
        const vx = cx + Math.cos(a) * r;
        const vy = cy + Math.sin(a) * r;
        if (s === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};

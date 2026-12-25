import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'wedgeCount',
    label: 'Wedge Count',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'barChance',
    label: 'Bar Density',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.35,
  },
  granularityParam(),
];

/**
 * Constructivist wedge — bold Russian-Constructivist diagonal wedges and bars
 * radiating from a strong off-center focal point, evoking Rodchenko/El Lissitzky
 * agit-prop posters: dynamic angular shards driving toward one corner.
 */
// scheme-mode: semantic — wedges + bars from fg pool
export const constructivistWedge: PatternGenerator = {
  name: 'constructivist-wedge',
  displayName: 'Constructivist Wedge',
  description: 'Diagonal Constructivist wedges radiating from an off-center focal point',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const wedgeCount = getParam(options, paramDefs, 'wedgeCount');
    const barChance = getParam(options, paramDefs, 'barChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const count = Math.max(3, Math.round(wedgeCount * granularity));

    // Off-center focal point.
    const fx = width * (0.2 + rand() * 0.25);
    const fy = height * (0.7 + rand() * 0.2);
    const reach = Math.hypot(width, height) * 1.4;
    const baseAngle = rand() * Math.PI * 2;
    const offset = Math.floor(rand() * fgColors.length);

    // Radiating wedges (drawn back to front, widest first).
    for (let i = 0; i < count; i++) {
      const a0 = baseAngle + (i / count) * Math.PI * 2;
      const spread = (Math.PI * 2 / count) * (0.5 + rand() * 0.6);
      const colorIdx = (offset + i) % fgColors.length;
      ctx.fillStyle = fgColors[colorIdx];
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + Math.cos(a0) * reach, fy + Math.sin(a0) * reach);
      ctx.lineTo(fx + Math.cos(a0 + spread) * reach, fy + Math.sin(a0 + spread) * reach);
      ctx.closePath();
      ctx.fill();
    }

    // Overlaid hard diagonal bars.
    const barAngle = baseAngle + Math.PI / 4;
    for (let i = 0; i < count; i++) {
      const place = rand();
      const barW = (4 + rand() * 18) * granularity;
      const colorIdx = (offset + i + 3) % fgColors.length;
      if (place > barChance) continue;
      const px = rand() * width;
      const py = rand() * height;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(barAngle);
      ctx.fillStyle = fgColors[colorIdx];
      ctx.fillRect(-reach / 2, -barW / 2, reach, barW);
      ctx.restore();
    }
  },
};

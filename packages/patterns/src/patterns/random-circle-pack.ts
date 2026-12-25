import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'circleCount', label: 'Circle Count', type: 'slider', min: 30, max: 300, step: 10, defaultValue: 120 },
  { key: 'minRadius', label: 'Min Radius', type: 'slider', min: 2, max: 14, step: 0.5, defaultValue: 5 },
  { key: 'maxRadius', label: 'Max Radius', type: 'slider', min: 10, max: 60, step: 2, defaultValue: 28 },
  { key: 'gap', label: 'Gap', type: 'slider', min: 0, max: 6, step: 0.5, defaultValue: 1.5 },
  { key: 'ringWidth', label: 'Ring Width', type: 'slider', min: 0, max: 8, step: 0.5, defaultValue: 0, advanced: true },
  granularityParam(),
];

interface Disc {
  x: number;
  y: number;
  r: number;
}

/**
 * Random (loose) circle packing — non-overlapping discs of varied radii dropped
 * at random and rejected if they collide, leaving organic open gaps. Optional
 * ring stroke. Count-only granularity (×g²); no per-pixel work.
 */
// scheme-mode: semantic — bg + scattered disc colors from fg pool
export const randomCirclePack: PatternGenerator = {
  name: 'random-circle-pack',
  displayName: 'Random Circle Pack',
  description: 'Loose random packing of non-overlapping discs with organic gaps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const targetCount = Math.floor(getParam(options, paramDefs, 'circleCount') * granularity * granularity);
    const minRadius = getParam(options, paramDefs, 'minRadius');
    const maxRadius = Math.max(minRadius + 1, getParam(options, paramDefs, 'maxRadius'));
    const gap = getParam(options, paramDefs, 'gap');
    const ringWidth = getParam(options, paramDefs, 'ringWidth');

    const placed: Disc[] = [];
    const maxAttempts = Math.min(width * height, targetCount * 40);
    let attempts = 0;

    while (placed.length < targetCount && attempts < maxAttempts) {
      attempts++;
      const want = minRadius + rand() * (maxRadius - minRadius);
      const x = rand() * width;
      const y = rand() * height;
      let ok = true;
      for (let i = 0; i < placed.length; i++) {
        const d = placed[i];
        if (Math.hypot(x - d.x, y - d.y) < d.r + want + gap) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      placed.push({ x, y, r: want });
    }

    for (let i = 0; i < placed.length; i++) {
      const d = placed[i];
      const color = fgColors[i % fgColors.length];
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      if (ringWidth > 0) {
        ctx.lineWidth = ringWidth;
        ctx.strokeStyle = color;
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        ctx.fill();
      }
    }
  },
};

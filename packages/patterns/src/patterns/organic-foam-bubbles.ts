import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'bubbleCount', label: 'Bubble Count', type: 'slider', min: 20, max: 260, step: 10, defaultValue: 110 },
  { key: 'minRadius', label: 'Min Radius', type: 'slider', min: 3, max: 20, step: 1, defaultValue: 7 },
  { key: 'maxRadius', label: 'Max Radius', type: 'slider', min: 14, max: 70, step: 2, defaultValue: 34 },
  { key: 'highlight', label: 'Highlight', type: 'slider', min: 0, max: 0.7, step: 0.05, defaultValue: 0.4, advanced: true },
  granularityParam(),
];

interface Bubble {
  x: number;
  y: number;
  r: number;
}

/**
 * Organic foam / bubble cluster — overlapping translucent discs jostled into a
 * froth, each with a soft radial highlight to read as a soap bubble. Slight
 * overlap is allowed (bubbles deform), unlike strict circle packing.
 * Count-only granularity (×g²); no per-pixel work.
 */
// scheme-mode: semantic — bg + translucent bubble colors from fg pool
export const organicFoamBubbles: PatternGenerator = {
  name: 'organic-foam-bubbles',
  displayName: 'Organic Foam Bubbles',
  description: 'Jostled translucent soap-bubble froth with soft highlights',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const targetCount = Math.floor(getParam(options, paramDefs, 'bubbleCount') * granularity * granularity);
    const minRadius = getParam(options, paramDefs, 'minRadius');
    const maxRadius = Math.max(minRadius + 1, getParam(options, paramDefs, 'maxRadius'));
    const highlight = getParam(options, paramDefs, 'highlight');

    const placed: Bubble[] = [];
    const maxAttempts = Math.min(width * height, targetCount * 30);
    let attempts = 0;
    // Allow soft overlap: reject only if centers are very close (deformed froth).
    const overlapTol = 0.55;

    while (placed.length < targetCount && attempts < maxAttempts) {
      attempts++;
      const want = minRadius + rand() * (maxRadius - minRadius);
      const x = rand() * width;
      const y = rand() * height;
      let ok = true;
      for (let i = 0; i < placed.length; i++) {
        const b = placed[i];
        if (Math.hypot(x - b.x, y - b.y) < (b.r + want) * overlapTol) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      placed.push({ x, y, r: want });
    }

    placed.sort((a, b) => b.r - a.r);
    for (let i = 0; i < placed.length; i++) {
      const b = placed[i];
      const color = fgColors[i % fgColors.length];
      ctx.fillStyle = withAlpha(color, 0.55);
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fill();
      if (highlight > 0) {
        ctx.fillStyle = withAlpha(lighten(color, highlight), 0.5);
        ctx.beginPath();
        ctx.arc(b.x - b.r * 0.3, b.y - b.r * 0.3, b.r * 0.32, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};

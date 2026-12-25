import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'circleCount', label: 'Circle Count', type: 'slider', min: 40, max: 400, step: 10, defaultValue: 160 },
  { key: 'minRadius', label: 'Min Radius', type: 'slider', min: 1, max: 12, step: 0.5, defaultValue: 3 },
  { key: 'gap', label: 'Gap', type: 'slider', min: 0, max: 4, step: 0.25, defaultValue: 1 },
  granularityParam(),
];

interface Disc {
  x: number;
  y: number;
  r: number;
}

/**
 * Apollonian-style gap-filling circle pack — greedily drops the largest circle
 * that fits in the remaining gaps, recursively filling interstices to mimic an
 * Apollonian gasket. Count-only granularity (×g²); no per-pixel work.
 */
// scheme-mode: semantic — bg + nested circle colors from fg pool
export const apollonianPack: PatternGenerator = {
  name: 'apollonian-pack',
  displayName: 'Apollonian Pack',
  description: 'Gap-filling nested circle packing in the spirit of an Apollonian gasket',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const targetCount = Math.floor(getParam(options, paramDefs, 'circleCount') * granularity * granularity);
    const minRadius = getParam(options, paramDefs, 'minRadius');
    const gap = getParam(options, paramDefs, 'gap');
    const maxRadius = Math.min(width, height) / 4;

    const placed: Disc[] = [];
    // Bound attempts by area so the large-size sweep never hangs.
    const maxAttempts = Math.min(width * height, targetCount * 60);
    let attempts = 0;

    while (placed.length < targetCount && attempts < maxAttempts) {
      attempts++;
      const x = rand() * width;
      const y = rand() * height;
      // Largest radius that fits given existing discs and canvas edges.
      let r = Math.min(x, y, width - x, height - y);
      if (r > maxRadius) r = maxRadius;
      for (let i = 0; i < placed.length; i++) {
        const d = placed[i];
        const dist = Math.hypot(x - d.x, y - d.y) - d.r - gap;
        if (dist < r) r = dist;
        if (r < minRadius) break;
      }
      if (r < minRadius) continue;
      placed.push({ x, y, r });
    }

    // Draw small-to-large so larger discs do not bury detail (painter order).
    placed.sort((a, b) => b.r - a.r);
    for (let i = 0; i < placed.length; i++) {
      const d = placed[i];
      ctx.fillStyle = fgColors[i % fgColors.length];
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

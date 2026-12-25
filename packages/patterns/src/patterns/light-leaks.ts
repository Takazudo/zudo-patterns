import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base number of color washes blooming inward from the canvas edges (scaled by granularity²).
  { type: 'slider', key: 'leakCount', label: 'Leak Count', min: 2, max: 12, step: 1, defaultValue: 4 },
  // How far each wash reaches into the frame, as a fraction of the canvas.
  { type: 'slider', key: 'reach', label: 'Reach', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  // Peak intensity of each color wash.
  { type: 'slider', key: 'intensity', label: 'Intensity', min: 0.1, max: 0.7, step: 0.05, defaultValue: 0.35, advanced: true },
  // Granularity multiplies the number of leaks (count-based: base * g²).
  granularityParam({ label: 'Density' }),
];

/**
 * Light Leaks — soft, warm color washes that bleed inward from the frame edges,
 * mimicking film stock exposed to stray light. Each leak is a soft radial bloom
 * anchored to an edge, layered with translucent alpha washes over the base.
 */
// scheme-mode: semantic — bg base washed with edge blooms from the fg pool
export const lightLeaks: PatternGenerator = {
  name: 'light-leaks',
  displayName: 'Light Leaks',
  description: 'Soft color washes bleeding inward from the frame edges, like film exposed to stray light',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const leakCountBase = getParam(options, paramDefs, 'leakCount');
    const reach = getParam(options, paramDefs, 'reach');
    const intensity = getParam(options, paramDefs, 'intensity');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Count-based pattern: density scales with granularity squared.
    const leakCount = Math.max(1, Math.round(leakCountBase * granularity * granularity));
    const minDim = Math.min(width, height);

    for (let i = 0; i < leakCount; i++) {
      // Consume rand() unconditionally for PRNG stability.
      const edge = Math.floor(rand() * 4); // 0=top 1=right 2=bottom 3=left
      const along = rand(); // position along the chosen edge
      const colorIdx = Math.floor(rand() * fgColors.length);
      const sizeJitter = 0.6 + rand() * 0.8;
      const color = fgColors[colorIdx % fgColors.length];

      // Anchor point on the edge and a direction pointing into the frame.
      let ax: number;
      let ay: number;
      let dirx: number;
      let diry: number;
      if (edge === 0) { ax = along * width; ay = 0; dirx = 0; diry = 1; }
      else if (edge === 1) { ax = width; ay = along * height; dirx = -1; diry = 0; }
      else if (edge === 2) { ax = along * width; ay = height; dirx = 0; diry = -1; }
      else { ax = 0; ay = along * height; dirx = 1; diry = 0; }

      // The bloom center sits a little inside the frame; radius reaches inward.
      const radius = minDim * reach * sizeJitter;
      const cx2 = ax + dirx * radius * 0.3;
      const cy2 = ay + diry * radius * 0.3;

      const grad = ctx.createRadialGradient(cx2, cy2, 0, cx2, cy2, radius);
      grad.addColorStop(0, withAlpha(color, intensity));
      grad.addColorStop(0.5, withAlpha(color, intensity * 0.4));
      grad.addColorStop(1, withAlpha(color, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }
  },
};

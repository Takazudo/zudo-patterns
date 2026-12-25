import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base number of dots along the spiral arms at granularity 1 (count-based).
  { type: 'slider', key: 'dots', label: 'Dot Count', min: 200, max: 1200, step: 50, defaultValue: 600 },
  // Number of spiral arms radiating from the center.
  { type: 'slider', key: 'arms', label: 'Spiral Arms', min: 1, max: 6, step: 1, defaultValue: 2 },
  // How tightly the arms wind (turns from center to edge).
  { type: 'slider', key: 'twist', label: 'Twist', min: 1.5, max: 7, step: 0.5, defaultValue: 4 },
  // Granularity multiplies the dot count by g^2 (count-based).
  granularityParam({ label: 'Dot Density' }),
];

/**
 * Dot Spiral Galaxy — dots arranged along logarithmic spiral arms sweeping out
 * from the canvas center, shrinking and fading toward the rim like a galaxy of
 * stars. The dot-spiral motif: hypnotic, radial, swirling.
 */
// scheme-mode: semantic — bg base with fg-colored dots along spiral arms
export const dotSpiralGalaxy: PatternGenerator = {
  name: 'dot-spiral-galaxy',
  displayName: 'Dot Spiral Galaxy',
  description: 'Dots along logarithmic spiral arms sweeping out from the center like a galaxy',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const dots = getParam(options, paramDefs, 'dots');
    const arms = getParam(options, paramDefs, 'arms');
    const twist = getParam(options, paramDefs, 'twist');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.sqrt(width * width + height * height) / 2;

    // Count-based: multiply by granularity^2, bound by width*height.
    const count = Math.min(width * height, Math.floor(dots * granularity * granularity));
    const start = Math.floor(rand() * fgColors.length);

    for (let i = 0; i < count; i++) {
      const arm = i % arms;
      const t = i / count; // 0 at center → 1 at rim
      const jitter = (rand() - 0.5) * 0.18; // small angular scatter
      const angle = (arm / arms) * Math.PI * 2 + t * twist * Math.PI * 2 + jitter;
      const r = t * maxR;
      const x = cx + Math.cos(angle) * r;
      const y = cy + Math.sin(angle) * r;
      if (x < -4 || x > width + 4 || y < -4 || y > height + 4) continue;
      // Dots shrink toward the rim.
      const dotR = Math.max(0.6, 3.2 * (1 - t * 0.7));
      ctx.fillStyle = fgColors[(start + arm) % fgColors.length];
      ctx.beginPath();
      ctx.arc(x, y, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

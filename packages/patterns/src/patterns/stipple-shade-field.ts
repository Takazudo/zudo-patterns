import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base number of stipple dots at granularity 1 (count-based).
  { type: 'slider', key: 'density', label: 'Stipple Density', min: 400, max: 2400, step: 50, defaultValue: 1200 },
  // Direction of the shading gradient that biases dot probability (radians).
  { type: 'slider', key: 'angle', label: 'Shade Angle', min: 0, max: 6.283, step: 0.1, defaultValue: 0.9 },
  // Max stipple dot radius in pixels.
  { type: 'slider', key: 'dotMax', label: 'Dot Size', min: 0.8, max: 3, step: 0.1, defaultValue: 1.6 },
  // Granularity multiplies the dot count by g^2 (count-based).
  granularityParam({ label: 'Stipple Density' }),
];

/**
 * Stipple Shade Field — hand-drawn-looking stippling where ink dots cluster
 * denser toward one side, building a tonal gradient out of pure dot density.
 * The hatch-artist's stipple shade: organic, scattered, directional.
 */
// scheme-mode: minimal-2 — bg base stippled with a single fg ink
export const stippleShadeField: PatternGenerator = {
  name: 'stipple-shade-field',
  displayName: 'Stipple Shade Field',
  description: 'Hand-drawn stipple dots clustering denser toward one side for a tonal gradient',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const angle = getParam(options, paramDefs, 'angle');
    const dotMax = getParam(options, paramDefs, 'dotMax');
    const granularity = getParam(options, paramDefs, 'granularity');

    const ink = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    ctx.fillStyle = ink;

    // Count-based: multiply by granularity^2. Bound by width*height (#spec).
    const count = Math.min(width * height, Math.floor(density * granularity * granularity));
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const diag = Math.abs(width * dx) + Math.abs(height * dy) || 1;

    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      // Projection along the shade axis → [0,1] probability of keeping the dot.
      const proj = (x * dx + y * dy) / diag;
      const keep = rand();
      const r = rand() * dotMax;
      // Denser toward the high-projection side. rand() consumed unconditionally above.
      if (keep < 0.15 + 0.85 * (proj * 0.5 + 0.5)) {
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.4, r), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of soft color wedges sweeping out from the burst center.
  { type: 'slider', key: 'rays', label: 'Rays', min: 6, max: 48, step: 1, defaultValue: 18 },
  // Peak opacity of each wedge where it meets the bright core.
  { type: 'slider', key: 'intensity', label: 'Intensity', min: 0.05, max: 0.5, step: 0.05, defaultValue: 0.22 },
  // How far off-center (as a fraction of min dimension) the burst origin sits.
  { type: 'slider', key: 'offset', label: 'Center Offset', min: 0, max: 0.4, step: 0.05, defaultValue: 0.15, advanced: true },
  // Granularity multiplies the ray count for a finer color fan.
  granularityParam({ label: 'Ray Density' }),
];

/**
 * Radial Color Burst — soft translucent wedges of palette color fanning out from
 * an off-center origin, each fading to transparent at the rim, forming a gentle
 * sunburst wash. A bright airy backdrop with subtle directional energy.
 */
// scheme-mode: semantic — bg base with color wedges drawn from the fg pool
export const radialColorBurst: PatternGenerator = {
  name: 'radial-color-burst',
  displayName: 'Radial Color Burst',
  description: 'Soft translucent color wedges fanning out from an off-center origin into a gentle sunburst',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const raysBase = getParam(options, paramDefs, 'rays');
    const intensity = getParam(options, paramDefs, 'intensity');
    const offset = getParam(options, paramDefs, 'offset');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    // Granularity scales the ray count — higher = denser color fan.
    const rays = Math.max(3, Math.round(raysBase * granularity));

    // Off-center burst origin, seeded direction (consume rand() unconditionally).
    const angle0 = rand() * Math.PI * 2;
    const cx = width / 2 + Math.cos(angle0) * minDim * offset;
    const cy = height / 2 + Math.sin(angle0) * minDim * offset;
    const radius = Math.sqrt(width * width + height * height);

    const colorStart = Math.floor(rand() * fgColors.length);
    const step = (Math.PI * 2) / rays;
    // Half-overlapping wedges so the fan reads continuous, not gapped.
    const half = step * 0.75;

    for (let i = 0; i < rays; i++) {
      const a = angle0 + i * step;
      const color = fgColors[(colorStart + i) % fgColors.length];
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      grad.addColorStop(0, withAlpha(color, intensity));
      grad.addColorStop(1, withAlpha(color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, a - half, a + half);
      ctx.closePath();
      ctx.fill();
    }
  },
};

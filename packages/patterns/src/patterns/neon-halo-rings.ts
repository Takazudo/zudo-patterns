import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of concentric neon halo rings scattered across the canvas.
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  // Number of concentric strokes per halo cluster (glow build-up).
  {
    type: 'slider',
    key: 'layers',
    label: 'Halo Layers',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  // Stroke glow width as a fraction of ring radius.
  {
    type: 'slider',
    key: 'glow',
    label: 'Glow Width',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  // B-type granularity — folds into base ring radius (bigger rings at higher).
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Neon Halo Rings (static) — glowing concentric neon rings.
 *
 * Each halo is a stack of additively-blended translucent circle strokes (outer
 * faint → inner bright) producing a soft neon glow without a blur filter. Rings
 * are scattered at random positions in shuffled fg colors over a dark bg.
 * Granularity scales the base ring radius. Ring count is bounded so total
 * stroke work stays far below width*height.
 */
// scheme-mode: semantic — neon ring colors from fg pool over dark bg
export const neonHaloRings: PatternGenerator = {
  name: 'neon-halo-rings',
  displayName: 'Neon Halo Rings',
  description: 'Glowing concentric neon rings scattered over a dark field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ringCount = getParam(options, paramDefs, 'ringCount');
    const layers = getParam(options, paramDefs, 'layers');
    const glow = getParam(options, paramDefs, 'glow');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const baseRadius = minDim * 0.12 * granularity;

    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    for (let i = 0; i < ringCount; i++) {
      // Per-ring placement, size, color — unconditional rand() draws.
      const cx = rand() * width;
      const cy = rand() * height;
      const radius = baseRadius * (0.4 + rand() * 0.9);
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

      for (let l = 0; l < layers; l++) {
        // Outer layers wider + fainter, inner thin + bright → glow falloff.
        const t = l / Math.max(1, layers - 1);
        const lw = radius * glow * (1 - t * 0.8);
        const alpha = 0.12 + t * 0.55;
        ctx.lineWidth = Math.max(0.5, lw);
        ctx.strokeStyle = withAlpha(color, alpha);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  },
};

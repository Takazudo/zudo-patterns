import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of lava globules drifting in the lamp.
  {
    type: 'slider',
    key: 'globules',
    label: 'Globules',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  // Vertical squash/stretch of each blob (lava-lamp wobble).
  {
    type: 'slider',
    key: 'wobble',
    label: 'Wobble',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  // Number of radial glow layers per globule.
  {
    type: 'slider',
    key: 'glowLayers',
    label: 'Glow Layers',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  // B-type granularity — folds into globule radius.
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
 * Lava Lamp Globules (static) — soft glowing blobs suspended in a lamp.
 *
 * Each globule is an ellipse (vertically wobbled) drawn as a stack of
 * radial-gradient glow layers (bright core → transparent edge) blended
 * additively, so overlapping blobs merge their light. Shuffled fg colors over a
 * dark bg. Granularity scales the globule radius. Count is small and bounded,
 * well under width*height work.
 */
// scheme-mode: semantic — globule colors from fg pool over dark bg
export const lavaLampGlobules: PatternGenerator = {
  name: 'lava-lamp-globules',
  displayName: 'Lava Lamp Globules',
  description: 'Soft glowing lava-lamp blobs suspended and merging in a dark column',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const globules = getParam(options, paramDefs, 'globules');
    const wobble = getParam(options, paramDefs, 'wobble');
    const glowLayers = getParam(options, paramDefs, 'glowLayers');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const baseR = minDim * 0.14 * granularity;

    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < globules; i++) {
      // Per-globule placement, size, stretch, color — unconditional rand() draws.
      const cx = rand() * width;
      const cy = rand() * height;
      const r = baseR * (0.4 + rand() * 0.9);
      const stretch = 1 + (rand() - 0.5) * 2 * wobble;
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, stretch);
      for (let l = glowLayers - 1; l >= 0; l--) {
        // Draw outer faint layers first, bright core last (painter's order).
        const lr = r * (0.3 + (l / Math.max(1, glowLayers - 1)) * 0.7);
        const alpha = 0.5 - (l / glowLayers) * 0.35;
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, lr);
        grad.addColorStop(0, withAlpha(color, alpha));
        grad.addColorStop(1, withAlpha(color, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, lr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.globalCompositeOperation = 'source-over';
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of colored bloom nodes scattered across the mesh.
  {
    type: 'slider',
    key: 'nodes',
    label: 'Mesh Nodes',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  // Bloom spread — radius of each node's soft glow as a fraction of min canvas dim.
  {
    type: 'slider',
    key: 'spread',
    label: 'Spread',
    min: 0.2,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Per-node bloom intensity (alpha at core).
  {
    type: 'slider',
    key: 'intensity',
    label: 'Intensity',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  // B-type granularity — folds into bloom radius (tighter blooms at higher).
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
 * Gradient Mesh Bloom (static) — soft overlapping color blooms.
 *
 * Each mesh node is a large radial-gradient bloom (core color → transparent)
 * blended additively so overlapping blooms mix into a smooth gradient-mesh
 * field. Nodes use shuffled fg colors over a dark bg. Granularity inversely
 * scales bloom radius (higher = tighter, more defined blooms). Node count is
 * tiny — work far below width*height.
 */
// scheme-mode: semantic — bloom colors from fg pool over dark bg
export const gradientMeshBloom: PatternGenerator = {
  name: 'gradient-mesh-bloom',
  displayName: 'Gradient Mesh Bloom',
  description: 'Soft overlapping color blooms melting into a smooth gradient mesh',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const nodes = getParam(options, paramDefs, 'nodes');
    const spread = getParam(options, paramDefs, 'spread');
    const intensity = getParam(options, paramDefs, 'intensity');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const baseR = (minDim * spread) / granularity;

    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < nodes; i++) {
      // Per-node placement, radius jitter, color — unconditional rand() draws.
      const cx = rand() * width;
      const cy = rand() * height;
      const r = baseR * (0.6 + rand() * 0.8);
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      grad.addColorStop(0, withAlpha(color, intensity));
      grad.addColorStop(0.5, withAlpha(color, intensity * 0.4));
      grad.addColorStop(1, withAlpha(color, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
    ctx.globalCompositeOperation = 'source-over';
  },
};

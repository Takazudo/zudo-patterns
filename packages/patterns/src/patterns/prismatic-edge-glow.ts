import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // How far the colored edge glow reaches inward (fraction of min dimension).
  { type: 'slider', key: 'reach', label: 'Glow Reach', min: 0.1, max: 0.6, step: 0.05, defaultValue: 0.3 },
  // Peak opacity of the prismatic fringe along the borders.
  { type: 'slider', key: 'intensity', label: 'Intensity', min: 0.1, max: 0.6, step: 0.05, defaultValue: 0.3 },
  // Granularity raises the number of nested glow rings for a smoother fringe.
  granularityParam({ label: 'Fringe Resolution' }),
];

/**
 * Prismatic Edge Glow — a clean central field framed by a soft chromatic fringe
 * that hugs the four edges, each side glowing a different palette hue that fades
 * inward. Like light refracting at the borders of a glass panel.
 */
// scheme-mode: semantic — clear bg center framed by edge glows from the fg pool
export const prismaticEdgeGlow: PatternGenerator = {
  name: 'prismatic-edge-glow',
  displayName: 'Prismatic Edge Glow',
  description: 'Clean center framed by a soft chromatic fringe hugging each edge, fading inward',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const reach = getParam(options, paramDefs, 'reach');
    const intensity = getParam(options, paramDefs, 'intensity');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const depth = minDim * reach;
    // Granularity controls how many nested rings build the fringe gradient.
    const rings = Math.max(4, Math.round(16 * granularity));

    // One seeded color per edge (consume rand() unconditionally).
    const c0 = Math.floor(rand() * fgColors.length);
    const edgeColors = [
      fgColors[c0 % fgColors.length],
      fgColors[(c0 + 1) % fgColors.length],
      fgColors[(c0 + 2) % fgColors.length],
      fgColors[(c0 + 3) % fgColors.length],
    ];

    // top, bottom, left, right gradients fading from edge toward center.
    const edges: Array<[number, number, number, number]> = [
      [0, 0, 0, depth],
      [0, height, 0, height - depth],
      [0, 0, depth, 0],
      [width, 0, width - depth, 0],
    ];

    for (let e = 0; e < 4; e++) {
      const [x0, y0, x1, y1] = edges[e];
      const grad = ctx.createLinearGradient(x0, y0, x1, y1);
      for (let i = 0; i <= rings; i++) {
        const t = i / rings;
        grad.addColorStop(t, withAlpha(edgeColors[e], intensity * Math.pow(1 - t, 2)));
      }
      ctx.fillStyle = grad;
      if (e < 2) {
        ctx.fillRect(0, e === 0 ? 0 : height - depth, width, depth);
      } else {
        ctx.fillRect(e === 2 ? 0 : width - depth, 0, depth, height);
      }
    }
  },
};

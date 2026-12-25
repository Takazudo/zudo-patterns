import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'ringSpacing',
    label: 'Ring Spacing',
    type: 'slider',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  {
    key: 'wobble',
    label: 'Ring Wobble',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.02,
    defaultValue: 0.4,
  },
  {
    key: 'segments',
    label: 'Ring Smoothness',
    type: 'slider',
    min: 24,
    max: 180,
    step: 6,
    defaultValue: 90,
  },
  colorOffsetParam(),
];

/**
 * Tree Rings — concentric wood-growth contours emanating from an off-centre
 * heart, each ring perturbed by noise so the contours wobble organically like
 * a cross-cut log.
 */
// scheme-mode: semantic — bg + ring strokes from fg pool
export const treeRings: PatternGenerator = {
  name: 'tree-rings',
  displayName: 'Tree Rings',
  description: 'Concentric wood tree-ring contours with organic wobble',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringSpacing = getParam(options, paramDefs, 'ringSpacing') / granularity;
    const wobble = getParam(options, paramDefs, 'wobble');
    const segments = Math.round(getParam(options, paramDefs, 'segments'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const noise = createNoise2D(rand);
    // Heart of the tree placed off-centre.
    const heartX = width * (0.3 + rand() * 0.4);
    const heartY = height * (0.3 + rand() * 0.4);
    const baseColorIdx = Math.floor(rand() * fgColors.length);

    const maxR = Math.hypot(width, height);
    const ringCount = Math.ceil(maxR / ringSpacing) + 2;
    const segs = segments;
    const wobbleAmp = ringSpacing * 0.6 * wobble;

    ctx.lineCap = 'round';

    for (let i = 1; i < ringCount; i++) {
      const baseR = i * ringSpacing;
      const color = fgColors[(baseColorIdx + colorOffset + (i % 2)) % fgColors.length];
      ctx.strokeStyle = withAlpha(color, 0.85);
      ctx.lineWidth = Math.max(0.6, ringSpacing * (i % 4 === 0 ? 0.25 : 0.12));
      ctx.beginPath();
      for (let s = 0; s <= segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        const nx = Math.cos(a);
        const ny = Math.sin(a);
        const n = noise(nx * 1.5 + i * 0.15, ny * 1.5 + i * 0.15);
        const rr = baseR + n * wobbleAmp;
        const px = heartX + nx * rr;
        const py = heartY + ny * rr;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  },
};

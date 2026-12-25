import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringSpacing',
    label: 'Ring Spacing',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'blockAspect',
    label: 'Block Aspect',
    min: 0.5,
    max: 3,
    step: 0.1,
    defaultValue: 1.5,
  },
  {
    type: 'slider',
    key: 'mortarWidth',
    label: 'Mortar Width',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1.5,
  },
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

// scheme-mode: minimal-2
export const cafeSpiral: PatternGenerator = {
  name: 'cafe-spiral',
  displayName: 'Cafe Wall Spiral',
  description: 'Offset rows of light and dark blocks wound into concentric rings, the mortar lines making the perfect circles read as a tightening spiral that does not exist.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const minDim = Math.min(width, height);
    const ringSpacing = Math.max(4, getParam(options, paramDefs, 'ringSpacing') / granularity);
    const blockAspect = getParam(options, paramDefs, 'blockAspect');
    const mortarWidth = Math.min(getParam(options, paramDefs, 'mortarWidth'), ringSpacing * 0.4);

    const fg = fgColors[0];
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.sqrt(cx * cx + cy * cy) + ringSpacing;

    // Number of rings
    const numRings = Math.max(2, Math.ceil(maxR / ringSpacing));

    for (let ring = 0; ring < numRings; ring++) {
      const r = ring * ringSpacing + ringSpacing * 0.5;
      if (r <= 0) continue;

      const circumference = Math.max(1, 2 * Math.PI * r);
      // Block arc size: blockAspect controls ratio of block arc to ring height
      const blockArcAngle = Math.max(0.1, (ringSpacing * blockAspect) / r);
      const numBlocks = Math.max(2, Math.ceil((2 * Math.PI) / (blockArcAngle * 2)));
      const anglePerBlock = (2 * Math.PI) / numBlocks;

      // Cafe-wall offset: alternate rings offset by half a block
      const phaseOffset = (ring % 2 === 0) ? 0 : anglePerBlock * 0.5;

      const innerR = Math.max(1, r - ringSpacing * 0.5 + mortarWidth);
      const outerR = r + ringSpacing * 0.5 - mortarWidth;
      if (outerR <= innerR) continue;

      // Angular mortar gap (arc length = mortarWidth at radius r)
      const mortarAngle = r > 0 ? mortarWidth / r : 0;

      ctx.fillStyle = fg;
      for (let b = 0; b < numBlocks; b++) {
        // Alternate light/dark blocks
        if (b % 2 !== 0) continue;

        const startAngle = b * anglePerBlock + phaseOffset + mortarAngle;
        const endAngle = (b + 1) * anglePerBlock + phaseOffset - mortarAngle;
        if (endAngle <= startAngle) continue;

        ctx.beginPath();
        ctx.arc(cx, cy, outerR, startAngle, endAngle);
        ctx.arc(cx, cy, innerR, endAngle, startAngle, true);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Guarantee at least one visible element: draw center dot if canvas is tiny
    if (minDim < 32) {
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(2, minDim * 0.1), 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

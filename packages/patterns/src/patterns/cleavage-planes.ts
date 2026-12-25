import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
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

// scheme-mode: indexed
export const cleavagePlanes: PatternGenerator = {
  name: 'cleavage-planes',
  displayName: 'Mineral Cleavage Planes',
  description: 'A mineral fractured along its cleavage, parallel sets of flat reflective steps offset across the surface like the stepped facets of split mica or galena.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const stepSpacing = Math.max(4, Math.round(20 / granularity));

    // Three families of cleavage planes at distinct angles
    const angles = [0, Math.PI / 4, Math.PI / 3];

    angles.forEach((angle, familyIdx) => {
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const color = fgColors[familyIdx % fgColors.length];

      ctx.globalAlpha = 0.55;
      ctx.fillStyle = color;

      // Project each point onto the perpendicular axis and band by step
      // We draw filled bands of alternating shades
      const diag = Math.sqrt(width * width + height * height);
      const numBands = Math.ceil(diag / stepSpacing) + 4;

      for (let b = -2; b < numBands; b++) {
        // Even/odd bands alternate lighter/darker
        if (b % 2 === 0) continue;
        const perpOffset = b * stepSpacing;

        // Draw a parallelogram strip at this angle
        // Perpendicular direction
        const px = -sin;
        const py = cos;

        // Find 4 corners of the strip
        const p0x = px * perpOffset - cos * diag;
        const p0y = py * perpOffset - sin * diag;
        const p1x = px * perpOffset + cos * diag;
        const p1y = py * perpOffset + sin * diag;
        const p2x = px * (perpOffset + stepSpacing) + cos * diag;
        const p2y = py * (perpOffset + stepSpacing) + sin * diag;
        const p3x = px * (perpOffset + stepSpacing) - cos * diag;
        const p3y = py * (perpOffset + stepSpacing) - sin * diag;

        ctx.beginPath();
        ctx.moveTo(p0x, p0y);
        ctx.lineTo(p1x, p1y);
        ctx.lineTo(p2x, p2y);
        ctx.lineTo(p3x, p3y);
        ctx.closePath();
        ctx.fill();
      }
    });

    ctx.globalAlpha = 1;
  },
};

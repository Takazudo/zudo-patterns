import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'domainCount',
    label: 'Domain Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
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

// scheme-mode: indexed
export const twinCrystal: PatternGenerator = {
  name: 'twin-crystal',
  displayName: 'Twin Crystal Domains',
  description: 'Mirror-twinned crystal domains meeting along straight composition planes, striped growth bands reversing direction across each twin boundary like staurolite.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const domainCount = Math.round(getParam(options, paramDefs, 'domainCount'));
    const stripeSpacing = Math.max(4, Math.round(16 / granularity));

    // Place domain boundary lines — straight vertical/horizontal partitions
    const boundaries: number[] = [];
    for (let i = 1; i < domainCount; i++) {
      boundaries.push((width / domainCount) * i);
    }

    // Draw each domain with mirrored stripe directions
    for (let d = 0; d < domainCount; d++) {
      const x0 = d === 0 ? 0 : boundaries[d - 1];
      const x1 = d < domainCount - 1 ? boundaries[d] : width;
      const domainWidth = x1 - x0;
      if (domainWidth <= 0) continue;

      const color = fgColors[d % fgColors.length];
      const altColor = fgColors[(d + 1) % fgColors.length];

      // Mirror stripe angle: even domains go left-leaning, odd go right-leaning
      const angle = d % 2 === 0 ? Math.PI / 4 : -Math.PI / 4;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, 0, domainWidth, height);
      ctx.clip();

      const diag = Math.sqrt(domainWidth * domainWidth + height * height) + stripeSpacing * 4;
      const numStripes = Math.ceil(diag / stripeSpacing) + 4;
      const cx = x0 + domainWidth / 2;
      const cy = height / 2;

      for (let s = -numStripes / 2; s < numStripes / 2; s++) {
        const perpOffset = s * stripeSpacing;
        const px = -sin;
        const py = cos;

        const p0x = cx + px * perpOffset - cos * diag;
        const p0y = cy + py * perpOffset - sin * diag;
        const p1x = cx + px * perpOffset + cos * diag;
        const p1y = cy + py * perpOffset + sin * diag;
        const p2x = cx + px * (perpOffset + stripeSpacing * 0.5) + cos * diag;
        const p2y = cy + py * (perpOffset + stripeSpacing * 0.5) + sin * diag;
        const p3x = cx + px * (perpOffset + stripeSpacing * 0.5) - cos * diag;
        const p3y = cy + py * (perpOffset + stripeSpacing * 0.5) - sin * diag;

        ctx.beginPath();
        ctx.moveTo(p0x, p0y);
        ctx.lineTo(p1x, p1y);
        ctx.lineTo(p2x, p2y);
        ctx.lineTo(p3x, p3y);
        ctx.closePath();
        ctx.fillStyle = s % 2 === 0 ? color : altColor;
        ctx.fill();
      }

      ctx.restore();
    }

    // Draw domain boundary lines
    ctx.strokeStyle = fgColors[fgColors.length - 1];
    ctx.lineWidth = 2;
    for (const bx of boundaries) {
      ctx.beginPath();
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx, height);
      ctx.stroke();
    }
  },
};

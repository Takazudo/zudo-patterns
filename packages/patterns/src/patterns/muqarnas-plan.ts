import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'rings',
    label: 'Rings',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'cellsPerRing',
    label: 'Cells Per Ring',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales overall size.
  granularityParam(),
];

// scheme-mode: indexed
export const muqarnasPlan: PatternGenerator = {
  name: 'muqarnas-plan',
  displayName: 'Muqarnas Plan Projection',
  description: 'The radial plan of a muqarnas vault flattened to two dimensions, nested tiers of squinch cells stepping inward in rotational rings toward a central boss.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rings = Math.max(2, Math.round(getParam(options, paramDefs, 'rings')));
    const cellsPerRing = Math.max(4, Math.round(getParam(options, paramDefs, 'cellsPerRing')));

    const cx = width / 2;
    const cy = height / 2;
    const maxR = (Math.min(width, height) * 0.48) / granularity;
    const ringStep = maxR / rings;

    void bg;

    // Draw rings from outside in
    for (let ring = rings - 1; ring >= 0; ring--) {
      const outerR = ringStep * (ring + 1);
      const innerR = ringStep * ring;
      const cells = cellsPerRing + ring * 2; // more cells in outer rings

      ctx.fillStyle = fgColors[ring % fgColors.length];

      for (let cell = 0; cell < cells; cell++) {
        const a0 = (cell / cells) * Math.PI * 2;
        const a1 = ((cell + 1) / cells) * Math.PI * 2;
        const amid = (a0 + a1) / 2;

        // Draw squinch cell as a stepped polygon
        // Outer arc segment + inset step + inner arc
        ctx.beginPath();
        // Outer edge
        ctx.arc(cx, cy, outerR, a0, a1);
        // Step inward (squinch notch)
        const stepR = (outerR + innerR) / 2;
        const notchAngle = Math.PI / cells * 0.3;
        ctx.lineTo(cx + Math.cos(amid + notchAngle) * stepR, cy + Math.sin(amid + notchAngle) * stepR);
        ctx.lineTo(cx + Math.cos(amid) * innerR * 1.1, cy + Math.sin(amid) * innerR * 1.1);
        ctx.lineTo(cx + Math.cos(amid - notchAngle) * stepR, cy + Math.sin(amid - notchAngle) * stepR);
        // Inner edge
        ctx.arc(cx, cy, innerR, a1, a0, true);
        ctx.closePath();

        // Alternate cell coloring by index
        ctx.fillStyle = fgColors[(ring + cell) % fgColors.length];
        ctx.fill();
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(0.5, ringStep * 0.04);
        ctx.stroke();
      }
    }

    // Central boss
    ctx.beginPath();
    ctx.arc(cx, cy, ringStep * 0.35, 0, Math.PI * 2);
    ctx.fillStyle = fgColors[0];
    ctx.fill();
    ctx.strokeStyle = bg;
    ctx.lineWidth = Math.max(0.5, ringStep * 0.04);
    ctx.stroke();
  },
};

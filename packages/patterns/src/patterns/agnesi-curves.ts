import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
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
export const agnesiCurves: PatternGenerator = {
  name: 'agnesi-curves',
  displayName: 'Witch of Agnesi Field',
  description:
    'Bell-shaped versiera curves stacked in rows, each a smooth shoulder falling away from a tall central hump, the classic cubic of Maria Agnesi.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowCountParam = Math.round(getParam(options, paramDefs, 'rowCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const rowCount = Math.max(1, Math.round(rowCountParam * granularity));
    const rowSpacing = height / rowCount;

    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    const steps = 200;

    for (let row = 0; row < rowCount + 1; row++) {
      const centerY = row * rowSpacing;
      // Scale parameter 'a' so the hump height fits within row spacing
      // Witch of Agnesi: y = 8a^3 / (x^2 + 4a^2)  — peak height = 2a at x=0
      const a = rowSpacing * 0.3;

      // X range: show the curve out to where y drops to ~5% of peak
      // y = 2a*0.05 when x^2 = 4a^2*(1/0.05 - 1) = 76a^2, so x ~ 8.7a
      const xRange = width / 2 + 4 * a;

      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const x = -xRange + (i / steps) * xRange * 2;
        const y = (8 * a * a * a) / (x * x + 4 * a * a);
        const px = x + width / 2;
        const py = centerY + rowSpacing * 0.5 - y;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  },
};

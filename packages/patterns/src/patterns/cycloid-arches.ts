import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'archWidth',
    label: 'Arch Width',
    min: 20,
    max: 160,
    step: 4,
    defaultValue: 80,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 5,
    step: 0.25,
    defaultValue: 2,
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
export const cycloidArches: PatternGenerator = {
  name: 'cycloid-arches',
  displayName: 'Cycloid Arch Rows',
  description:
    'Rows of rolling-wheel cycloid arches, the brachistochrone curve a point on a turning rim sweeps, stacked into a rhythmic arcade of fastest-descent humps.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const archWidthParam = getParam(options, paramDefs, 'archWidth');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    // Cycloid arch width = 2*pi*r, so r = archWidth / (2*pi)
    const archWidth = archWidthParam / granularity;
    const r = archWidth / (2 * Math.PI);
    // One arch height = 2r
    const archHeight = 2 * r;
    const rowSpacing = archHeight * 1.1;

    const rows = Math.ceil(height / rowSpacing) + 4;
    const steps = 120;

    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      const baseY = row * rowSpacing + rowSpacing * 0.5;

      if (baseY < -archHeight * 2 || baseY > height + archHeight * 2) continue;

      // How many arches fit across width
      const archCount = Math.ceil(width / archWidth) + 4;
      for (let col = -2; col < archCount; col++) {
        const startX = col * archWidth;
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const t = (i / steps) * Math.PI * 2;
          // Cycloid: x = r*(t - sin(t)), y = r*(1 - cos(t))
          const x = startX + r * (t - Math.sin(t));
          const y = baseY + archHeight - r * (1 - Math.cos(t));
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  },
};

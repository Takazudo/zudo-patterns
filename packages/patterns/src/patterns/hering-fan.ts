import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rayCount',
    label: 'Ray Count',
    min: 8,
    max: 80,
    step: 2,
    defaultValue: 30,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.2,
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
export const heringFan: PatternGenerator = {
  name: 'hering-fan',
  displayName: 'Hering Fan',
  description: 'Two perfectly straight verticals that seem to bow apart, overlaid on a radiating fan of lines that bends the eye into the classic Hering distortion.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rayCount = Math.max(4, Math.round(getParam(options, paramDefs, 'rayCount') * granularity));
    const lw = getParam(options, paramDefs, 'lineWidth');

    const fg = fgColors[0];
    const cx = width / 2;
    const cy = height / 2;
    const diagonal = Math.sqrt(width * width + height * height);

    ctx.strokeStyle = fg;
    ctx.lineWidth = lw;

    // Draw radial fan from focal point
    for (let i = 0; i < rayCount; i++) {
      const angle = (i / rayCount) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(angle) * diagonal, cy + Math.sin(angle) * diagonal);
      ctx.stroke();
    }

    // Draw two straight vertical test lines (the "Hering" lines)
    const offset = width * 0.2;
    ctx.lineWidth = lw * 2;

    ctx.beginPath();
    ctx.moveTo(cx - offset, 0);
    ctx.lineTo(cx - offset, height);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx + offset, 0);
    ctx.lineTo(cx + offset, height);
    ctx.stroke();
  },
};

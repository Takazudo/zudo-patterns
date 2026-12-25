import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'conductorCount',
    label: 'Conductor Count',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'waviness',
    label: 'Waviness',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'gapRatio',
    label: 'Gap Ratio',
    min: 0.05,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.2,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Ribbon Cable Bundle — parallel insulated conductors running across the canvas,
 * each a smooth sine-wave ribbon in a rotating color, like a flat ribbon cable.
 */
// scheme-mode: semantic — bg + conductor colors from fg pool
export const ribbonCableBundle: PatternGenerator = {
  name: 'ribbon-cable-bundle',
  displayName: 'Ribbon Cable Bundle',
  description: 'Parallel insulated conductors waving across like a ribbon cable',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const conductorCount = getParam(options, paramDefs, 'conductorCount');
    const waviness = getParam(options, paramDefs, 'waviness');
    const gapRatio = getParam(options, paramDefs, 'gapRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const lane = (height / conductorCount) / granularity;
    const lanes = Math.ceil(height / lane) + 4;
    const ribbonW = lane * (1 - gapRatio);
    const amp = lane * waviness * 2;

    ctx.lineWidth = ribbonW;
    ctx.lineCap = 'round';

    const segCount = 48;
    const dx = width / segCount;

    for (let i = -2; i < lanes; i++) {
      const baseY = i * lane + lane / 2;
      const ci = Math.floor(rand() * fgColors.length);
      // Per-conductor phase / frequency so ribbons aren't all in sync.
      const phase = rand() * Math.PI * 2;
      const freq = 1 + Math.floor(rand() * 3);
      ctx.strokeStyle = fgColors[ci % fgColors.length];

      ctx.beginPath();
      for (let s = 0; s <= segCount; s++) {
        const x = s * dx;
        const y = baseY + Math.sin((x / width) * Math.PI * 2 * freq + phase) * amp;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};

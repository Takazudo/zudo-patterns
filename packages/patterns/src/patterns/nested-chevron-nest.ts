import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'apexCount',
    label: 'Apex Count',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.2,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.55,
    advanced: true,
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

/**
 * Nested Chevron Nest — concentric chevrons that nest within one another.
 *
 * Stacked stroked chevron lines share a common apex column and step downward,
 * each successive line tracing a larger V so they read as nested arrowheads.
 */
// scheme-mode: semantic — bg + nested chevron stroke colors from fg pool
export const nestedChevronNest: PatternGenerator = {
  name: 'nested-chevron-nest',
  displayName: 'Nested Chevron Nest',
  description: 'Concentric stroked chevrons nesting downward across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const apexCount = Math.max(1, Math.round(getParam(options, paramDefs, 'apexCount')));
    const lineWidthFrac = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const ringH = (height / ringCount) / granularity;
    const segW = width / apexCount;
    const amp = ringH * 0.9;

    const rows = Math.ceil(height / ringH) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';
    ctx.lineWidth = Math.max(1, ringH * lineWidthFrac);

    for (let row = -2; row < rows; row++) {
      const cy = row * ringH;
      ctx.strokeStyle = fgColors[wrapIndex(row + startColor, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(-segW, cy + amp);
      for (let a = -1; a <= apexCount; a++) {
        ctx.lineTo((a + 0.5) * segW, cy - amp);
        ctx.lineTo((a + 1) * segW, cy + amp);
      }
      ctx.stroke();
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base number of scattered halo rings at granularity 1.
  { type: 'slider', key: 'ringCount', label: 'Ring Count', min: 20, max: 120, step: 5, defaultValue: 60 },
  // Maximum halo radius relative to the smaller canvas dimension.
  { type: 'slider', key: 'maxRadius', label: 'Max Radius', min: 0.04, max: 0.18, step: 0.01, defaultValue: 0.1 },
  // Stroke width of each halo in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  // Granularity scales the ring count (density).
  granularityParam({ label: 'Ring Density' }),
];

/**
 * Halo Ring Scatter — randomly scattered open halo rings of varying radius,
 * a loose freckled field of glowing circle outlines. Count-based granularity.
 */
// scheme-mode: semantic — bg + fgColors randomly assigned per halo
export const haloRingScatter: PatternGenerator = {
  name: 'halo-ring-scatter',
  displayName: 'Halo Ring Scatter',
  description: 'A scattered field of open halo rings at random positions and sizes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const maxRadius = getParam(options, paramDefs, 'maxRadius');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.lineWidth = lineWidth;
    const minDim = Math.min(width, height);
    const count = Math.max(1, Math.floor(ringCount * granularity * granularity));
    const maxR = minDim * maxRadius;

    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const radius = maxR * (0.3 + rand() * 0.7);
      const colorIdx = Math.floor(rand() * fgColors.length);
      ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
};

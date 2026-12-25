import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'busCount',
    label: 'Bus Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'fanWidth',
    label: 'Fan Width',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'traceWidth',
    label: 'Trace Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Trace Fan-Out — bundles of traces fanning out from a tight pad on the left edge
 * to a spread row of pads on the right, like signal escape-routing from a BGA.
 */
// scheme-mode: semantic — bg + trace/pad colors from fg pool
export const traceFanout: PatternGenerator = {
  name: 'trace-fanout',
  displayName: 'Trace Fan-Out',
  description: 'Bundles of traces fanning from a tight pad to a spread of pads',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const busCountParam = getParam(options, paramDefs, 'busCount');
    const fanWidth = Math.round(getParam(options, paramDefs, 'fanWidth'));
    const traceWidth = getParam(options, paramDefs, 'traceWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the number of fan bundles stacked vertically.
    const busCount = Math.max(2, Math.round(busCountParam * granularity));
    const bandH = height / busCount;

    ctx.lineWidth = traceWidth;
    ctx.lineCap = 'round';

    for (let b = 0; b < busCount; b++) {
      const cy = (b + 0.5) * bandH;
      // Source pad x near left, fan target spread on the right.
      const srcX = width * (0.05 + rand() * 0.15);
      const dstX = width * (0.7 + rand() * 0.25);
      const spread = bandH * (0.7 + rand() * 0.5);
      const ci = Math.floor(rand() * fgColors.length);
      const color = fgColors[ci % fgColors.length];
      ctx.strokeStyle = color;
      ctx.fillStyle = color;

      // Source pad.
      ctx.beginPath();
      ctx.arc(srcX, cy, traceWidth * 2, 0, Math.PI * 2);
      ctx.fill();

      for (let t = 0; t < fanWidth; t++) {
        const frac = fanWidth === 1 ? 0.5 : t / (fanWidth - 1);
        const dstY = cy + (frac - 0.5) * spread;
        // Fan-out trace: straight escape, then a smooth bend to its pad.
        const midX = srcX + (dstX - srcX) * 0.35;
        ctx.beginPath();
        ctx.moveTo(srcX, cy);
        ctx.lineTo(midX, cy);
        ctx.quadraticCurveTo(midX + (dstX - midX) * 0.4, dstY, dstX, dstY);
        ctx.stroke();

        // Destination pad.
        ctx.beginPath();
        ctx.arc(dstX, dstY, traceWidth * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};

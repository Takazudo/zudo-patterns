import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'startAngle',
    label: 'Start Angle',
    min: 0,
    max: 360,
    step: 1,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'colorStops',
    label: 'Color Stops',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  // Granularity scales angular resolution (number of pie slices drawn).
  granularityParam({ label: 'Sweep Granularity' }),
];

/**
 * Conic gradient wash — a smooth color rotation sweeping around a center
 * point. Multiple palette colors are spread evenly around the circle and
 * blended, producing a soft pinwheel-of-hue background.
 */
// scheme-mode: semantic — bg base + N fg stops swept around the center
export const conicFoundationWash: PatternGenerator = {
  name: 'conic-foundation-wash',
  displayName: 'Conic Foundation Wash',
  description: 'Smooth conic color sweep around a center point',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const startAngle = getParam(options, paramDefs, 'startAngle');
    const colorStops = Math.max(2, Math.round(getParam(options, paramDefs, 'colorStops')));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Build the ring of stop colors; consume one rand() for rotation offset.
    const offset = Math.floor(rand() * fgColors.length);
    const stops: string[] = [];
    for (let i = 0; i < colorStops; i++) {
      stops.push(fgColors[(offset + i) % fgColors.length]);
    }

    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.sqrt(width * width + height * height) / 2 + 2;
    const startRad = (startAngle * Math.PI) / 180;

    // Angular slices scaled by granularity for smoothness.
    const slices = Math.max(36, Math.round(180 * granularity));
    const da = (Math.PI * 2) / slices;

    for (let i = 0; i < slices; i++) {
      const frac = i / slices;
      // Position within the color ring.
      const pos = frac * colorStops;
      const a = Math.floor(pos) % colorStops;
      const b = (a + 1) % colorStops;
      const t = pos - Math.floor(pos);
      ctx.fillStyle = lerpColor(stops[a], stops[b], t);

      const a0 = startRad + i * da;
      const a1 = a0 + da + 0.01;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, a0, a1);
      ctx.closePath();
      ctx.fill();
    }
  },
};

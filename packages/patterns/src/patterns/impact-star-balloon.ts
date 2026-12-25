import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of impact balloons per unit area at granularity 1.
  { type: 'slider', key: 'density', label: 'Balloon Density', min: 3, max: 16, step: 1, defaultValue: 7 },
  // Base balloon radius in px.
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 22, max: 70, step: 1, defaultValue: 42 },
  // Number of points on the impact-star outline.
  { type: 'slider', key: 'points', label: 'Star Points', min: 6, max: 16, step: 1, defaultValue: 10 },
  // Outline thickness relative to balloon size.
  { type: 'slider', key: 'strokeWeight', label: 'Outline Weight', min: 0.03, max: 0.12, step: 0.005, defaultValue: 0.06 },
  colorOffsetParam(),
  // Count-based pattern: granularity multiplies the balloon count by g².
  granularityParam({ label: 'Balloon Density (Granularity)' }),
];

/**
 * Impact Star Balloon — hollow, outlined star-burst speech balloons (the
 * jagged "impact" fukidashi used for shouts and exclamations). Each balloon is
 * a spiky star ring left open inside so text/photo shows through; they are
 * loosely scattered and over-scanned so the open centers tile the frame.
 */
// scheme-mode: semantic — bg + fg-colored hollow star outlines
export const impactStarBalloon: PatternGenerator = {
  name: 'impact-star-balloon',
  displayName: 'Impact Star Balloon',
  description: 'Scattered hollow star-burst impact speech balloons, outlined only',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const points = Math.round(getParam(options, paramDefs, 'points'));
    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const base = (density * (width + 4) * (height + 4)) / (minDim * minDim);
    const count = Math.max(3, Math.floor(base * granularity * granularity));
    const size = balloonSize / granularity;

    ctx.lineJoin = 'round';

    type Balloon = { x: number; y: number; r: number; rot: number; jitter: number; color: string };
    const balloons: Balloon[] = [];
    for (let i = 0; i < count; i++) {
      const x = rand() * (width + 4) - 2;
      const y = rand() * (height + 4) - 2;
      const v = rand();
      const rot = rand() * Math.PI * 2;
      const jit = 0.06 + rand() * 0.12;
      const colorPick = Math.floor(rand() * fgColors.length);
      const r = size * (0.7 + v * 0.6);
      const color = fgColors[(colorPick + colorOffset) % fgColors.length];
      balloons.push({ x, y, r, rot, jitter: jit, color });
    }

    balloons.sort((a, b) => b.r - a.r);

    for (const b of balloons) {
      if (b.r <= 1) continue;
      const inner = b.r * (0.52 + b.jitter);
      ctx.strokeStyle = b.color;
      ctx.lineWidth = Math.max(1, b.r * strokeWeight);
      ctx.beginPath();
      const steps = points * 2;
      for (let k = 0; k < steps; k++) {
        const a = b.rot + (k * Math.PI) / points;
        // Alternate outer spike / inner notch, with a touch of per-tip jitter.
        const isTip = k % 2 === 0;
        const baseR = isTip ? b.r : inner;
        const radius = baseR * (1 + (isTip ? b.jitter * Math.sin(k * 1.7) : 0));
        const px = b.x + Math.cos(a) * radius;
        const py = b.y + Math.sin(a) * radius;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  },
};

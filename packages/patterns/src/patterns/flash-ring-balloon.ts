import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of flash rings per unit area at granularity 1.
  { type: 'slider', key: 'density', label: 'Ring Density', min: 3, max: 16, step: 1, defaultValue: 7 },
  // Base ring radius in px.
  { type: 'slider', key: 'ringSize', label: 'Ring Size', min: 20, max: 66, step: 1, defaultValue: 40 },
  // Number of radiating burst spokes around each ring.
  { type: 'slider', key: 'spokes', label: 'Burst Spokes', min: 8, max: 24, step: 1, defaultValue: 14 },
  // Outline thickness relative to ring size.
  { type: 'slider', key: 'strokeWeight', label: 'Outline Weight', min: 0.03, max: 0.12, step: 0.005, defaultValue: 0.06 },
  colorOffsetParam(),
  // Count-based pattern: granularity multiplies the ring count by g².
  granularityParam({ label: 'Ring Density (Granularity)' }),
];

/**
 * Flash Ring Balloon — hollow outlined explosion-ring fukidashi: a clean open
 * circle with short radiating burst spokes around its rim, like a comic
 * "flash" balloon. Rings are left empty inside so a photo or word shows
 * through, and are scattered loosely with over-scan so the burst frames space.
 */
// scheme-mode: semantic — bg + fg-colored hollow flash rings
export const flashRingBalloon: PatternGenerator = {
  name: 'flash-ring-balloon',
  displayName: 'Flash Ring Balloon',
  description: 'Scattered hollow explosion-ring balloons with radiating burst spokes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const ringSize = getParam(options, paramDefs, 'ringSize');
    const spokes = Math.round(getParam(options, paramDefs, 'spokes'));
    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const base = (density * (width + 4) * (height + 4)) / (minDim * minDim);
    const count = Math.max(3, Math.floor(base * granularity * granularity));
    const size = ringSize / granularity;

    ctx.lineCap = 'round';

    type Ring = { x: number; y: number; r: number; rot: number; color: string };
    const rings: Ring[] = [];
    for (let i = 0; i < count; i++) {
      const x = rand() * (width + 4) - 2;
      const y = rand() * (height + 4) - 2;
      const v = rand();
      const rot = rand() * Math.PI * 2;
      const colorPick = Math.floor(rand() * fgColors.length);
      const r = size * (0.7 + v * 0.6);
      const color = fgColors[(colorPick + colorOffset) % fgColors.length];
      rings.push({ x, y, r, rot, color });
    }

    rings.sort((a, b) => b.r - a.r);

    for (const ring of rings) {
      if (ring.r <= 1) continue;
      const lw = Math.max(1, ring.r * strokeWeight);
      ctx.strokeStyle = ring.color;
      ctx.lineWidth = lw;

      // The open ring rim.
      const rimR = ring.r * 0.68;
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, rimR, 0, Math.PI * 2);
      ctx.stroke();

      // Radiating burst spokes just outside the rim.
      for (let k = 0; k < spokes; k++) {
        const a = ring.rot + (k * Math.PI * 2) / spokes;
        const inR = rimR * 1.12;
        const outR = ring.r * (0.95 + (k % 2 === 0 ? 0.1 : 0));
        ctx.beginPath();
        ctx.moveTo(ring.x + Math.cos(a) * inR, ring.y + Math.sin(a) * inR);
        ctx.lineTo(ring.x + Math.cos(a) * outR, ring.y + Math.sin(a) * outR);
        ctx.stroke();
      }
    }
  },
};

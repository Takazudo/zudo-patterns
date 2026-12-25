import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Average balloon diameter at granularity 1, in px.
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 40, max: 160, step: 2, defaultValue: 88 },
  // Outline thickness as a fraction of balloon size.
  { type: 'slider', key: 'outline', label: 'Outline Weight', min: 0.02, max: 0.1, step: 0.005, defaultValue: 0.05 },
  // Per-balloon size jitter (0 = uniform, 0.6 = very varied).
  { type: 'slider', key: 'sizeVariance', label: 'Size Variance', min: 0, max: 0.6, step: 0.05, defaultValue: 0.35 },
  colorOffsetParam(),
  // Granularity divides spacing: higher = smaller, denser balloons.
  granularityParam({ label: 'Density' }),
];

/**
 * Speech Balloon Scatter — classic oval manga speech balloons with a pointer
 * tail, scattered loosely across the field. Each balloon is STROKED only so the
 * interior stays open negative space — a photo can sit behind and text on top.
 * Drawn large-first so smaller balloons nestle in front.
 */
// scheme-mode: semantic — bg base, balloon outlines from fg pool
export const speechBalloonScatter: PatternGenerator = {
  name: 'speech-balloon-scatter',
  displayName: 'Speech Balloon Scatter',
  description: 'Scattered oval speech balloons with pointer tails and open hollow interiors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseSize = getParam(options, paramDefs, 'balloonSize');
    const outline = getParam(options, paramDefs, 'outline');
    const sizeVariance = getParam(options, paramDefs, 'sizeVariance');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const size = baseSize / granularity;

    // Loose scatter: count from canvas area / balloon footprint, scaled by g².
    const area = (width + 4) * (height + 4);
    const footprint = Math.max(1, size * size * 1.4);
    const count = Math.min(
      Math.floor(width * height),
      Math.max(3, Math.floor((area / footprint) * granularity * granularity)),
    );

    type Balloon = { x: number; y: number; rx: number; ry: number; color: string; tail: number };
    const balloons: Balloon[] = [];
    for (let i = 0; i < count; i++) {
      const x = rand() * (width + size) - size / 2;
      const y = rand() * (height + size) - size / 2;
      const v = rand();
      const rx = (size / 2) * (0.55 + v * sizeVariance + 0.1);
      const ry = rx * (0.62 + rand() * 0.18);
      const color = fgColors[(Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length];
      // Tail direction: 8 compass headings, lower-left biased like real manga.
      const tail = Math.floor(rand() * 8);
      balloons.push({ x, y, rx, ry, color, tail });
    }

    balloons.sort((a, b) => b.rx - a.rx);

    ctx.lineJoin = 'round';
    for (const b of balloons) {
      if (b.rx <= 1 || b.ry <= 1) continue;
      ctx.strokeStyle = b.color;
      ctx.lineWidth = Math.max(1, b.rx * 2 * outline);

      // Tail pointing outward from the balloon body.
      const ang = (b.tail / 8) * Math.PI * 2 + Math.PI / 2;
      const baseAng = 0.32; // half-width of the tail base on the ellipse
      const tip = Math.max(b.rx, b.ry) * 0.9;
      const bx1 = b.x + Math.cos(ang - baseAng) * b.rx;
      const by1 = b.y + Math.sin(ang - baseAng) * b.ry;
      const bx2 = b.x + Math.cos(ang + baseAng) * b.rx;
      const by2 = b.y + Math.sin(ang + baseAng) * b.ry;
      const tx = b.x + Math.cos(ang) * (Math.max(b.rx, b.ry) + tip);
      const ty = b.y + Math.sin(ang) * (Math.max(b.rx, b.ry) + tip);

      ctx.beginPath();
      ctx.ellipse(b.x, b.y, b.rx, b.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      // Tail: open V so the body outline still reads as one balloon.
      ctx.beginPath();
      ctx.moveTo(bx1, by1);
      ctx.lineTo(tx, ty);
      ctx.lineTo(bx2, by2);
      ctx.stroke();
    }
  },
};

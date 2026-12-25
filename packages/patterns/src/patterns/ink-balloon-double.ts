import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Average balloon diameter at granularity 1, in px.
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 50, max: 180, step: 2, defaultValue: 104 },
  // Bold inner ink line thickness as a fraction of balloon size.
  { type: 'slider', key: 'inkWeight', label: 'Ink Weight', min: 0.04, max: 0.14, step: 0.005, defaultValue: 0.08 },
  // Gap between the bold inner line and the thin outer line, fraction of size.
  { type: 'slider', key: 'doubleGap', label: 'Double Gap', min: 0.04, max: 0.16, step: 0.01, defaultValue: 0.09 },
  // Per-balloon size jitter.
  { type: 'slider', key: 'sizeVariance', label: 'Size Variance', min: 0, max: 0.5, step: 0.05, defaultValue: 0.28 },
  colorOffsetParam(),
  // Granularity divides spacing: higher = smaller, denser balloons.
  granularityParam({ label: 'Density' }),
];

/**
 * Ink Balloon Double — oval speech balloons drawn with a bold manga-ink double
 * outline: a heavy inner line wrapped by a thin outer line, with a sharp pointer
 * tail. Stroked only, so the interior stays open for a photo behind and text on
 * top. The doubled contour gives the punchy, inked comic-panel weight.
 */
// scheme-mode: semantic — bg base, double ink outlines from fg pool
export const inkBalloonDouble: PatternGenerator = {
  name: 'ink-balloon-double',
  displayName: 'Ink Balloon Double',
  description: 'Oval balloons with bold manga-ink double outlines, hollow interiors, sharp tails',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseSize = getParam(options, paramDefs, 'balloonSize');
    const inkWeight = getParam(options, paramDefs, 'inkWeight');
    const doubleGap = getParam(options, paramDefs, 'doubleGap');
    const sizeVariance = getParam(options, paramDefs, 'sizeVariance');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const size = baseSize / granularity;

    const area = (width + 4) * (height + 4);
    const footprint = Math.max(1, size * size * 1.6);
    const count = Math.min(
      Math.floor(width * height),
      Math.max(2, Math.floor((area / footprint) * granularity * granularity)),
    );

    type Balloon = { x: number; y: number; rx: number; ry: number; color: string; tail: number };
    const balloons: Balloon[] = [];
    for (let i = 0; i < count; i++) {
      const x = rand() * (width + size) - size / 2;
      const y = rand() * (height + size) - size / 2;
      const v = rand();
      const rx = (size / 2) * (0.6 + v * sizeVariance + 0.1);
      const ry = rx * (0.66 + rand() * 0.16);
      const color = fgColors[(Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length];
      const tail = Math.floor(rand() * 8);
      balloons.push({ x, y, rx, ry, color, tail });
    }

    balloons.sort((a, b) => b.rx - a.rx);

    ctx.lineJoin = 'round';
    for (const b of balloons) {
      if (b.rx <= 1 || b.ry <= 1) continue;
      const bold = Math.max(1.5, b.rx * 2 * inkWeight);
      const thin = Math.max(1, bold * 0.4);
      const gap = b.rx * 2 * doubleGap;

      const ang = (b.tail / 8) * Math.PI * 2 + Math.PI / 2;
      const baseAng = 0.3;
      const tip = Math.max(b.rx, b.ry) * 0.95;
      const drawTail = (rx: number, ry: number) => {
        const bx1 = b.x + Math.cos(ang - baseAng) * rx;
        const by1 = b.y + Math.sin(ang - baseAng) * ry;
        const bx2 = b.x + Math.cos(ang + baseAng) * rx;
        const by2 = b.y + Math.sin(ang + baseAng) * ry;
        const tx = b.x + Math.cos(ang) * (Math.max(rx, ry) + tip);
        const ty = b.y + Math.sin(ang) * (Math.max(rx, ry) + tip);
        ctx.beginPath();
        ctx.moveTo(bx1, by1);
        ctx.lineTo(tx, ty);
        ctx.lineTo(bx2, by2);
        ctx.stroke();
      };

      // Outer thin line (slightly larger), then bold inner line.
      ctx.strokeStyle = b.color;
      ctx.lineWidth = thin;
      ctx.beginPath();
      ctx.ellipse(b.x, b.y, b.rx + gap, b.ry + gap, 0, 0, Math.PI * 2);
      ctx.stroke();
      drawTail(b.rx + gap, b.ry + gap);

      ctx.lineWidth = bold;
      ctx.beginPath();
      ctx.ellipse(b.x, b.y, b.rx, b.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      drawTail(b.rx, b.ry);
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hexSize', label: 'Hex Size', min: 5, max: 30, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'turns', label: 'Spiral Tightness', min: 0.4, max: 2.2, step: 0.05, defaultValue: 1 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Hexagon Spiral — flat-top hexagons placed along an Archimedean spiral expanding
 * from the canvas center, each tile rotated to face along the spiral so the field
 * reads as a swirling hex galaxy. Color cycles with arm distance.
 */
// scheme-mode: semantic — bg fill + spiraling hexagons colored from fg pool
export const hexagonSpiral: PatternGenerator = {
  name: 'hexagon-spiral',
  displayName: 'Hexagon Spiral',
  description: 'Hexagons placed along an expanding Archimedean spiral',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const hexSize = getParam(options, paramDefs, 'hexSize');
    const turns = getParam(options, paramDefs, 'turns');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const r = Math.max(3, hexSize) / granularity;
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2 + r * 2;

    ctx.lineWidth = Math.max(0.4, 1 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    // Archimedean spiral: radius grows by ~hex spacing per turn. b controls
    // radial growth per radian; smaller turns → tighter coils.
    const spacing = r * Math.sqrt(3);
    const b = (spacing / (2 * Math.PI)) / turns;

    // Bound iterations by canvas area so large canvases stay fast.
    const maxSteps = Math.min(width * height, 200000);

    const hex = (x: number, y: number, rot: number, color: string): void => {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i + rot;
        const px = x + Math.cos(a) * r;
        const py = y + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = fgColors[(colorOffset + 3) % fgColors.length];
      ctx.stroke();
    };

    // Always draw a center hex so the canvas is non-empty even at tiny sizes.
    let theta = 0;
    let idx = 0;
    hex(cx, cy, 0, fgColors[colorOffset % fgColors.length]);

    // Walk outward keeping roughly constant arc spacing between hexes.
    let steps = 0;
    while (steps < maxSteps) {
      steps++;
      // Consume rand() unconditionally for PRNG stability.
      const _u = rand();
      void _u;

      const radius = b * theta;
      if (radius > maxR) break;
      // Advance theta so that arc length ≈ spacing.
      theta += spacing / Math.max(b * theta, spacing);
      idx++;
      const rr = b * theta;
      if (rr > maxR) break;
      const x = cx + Math.cos(theta) * rr;
      const y = cy + Math.sin(theta) * rr;
      if (x < -r * 2 || x > width + r * 2 || y < -r * 2 || y > height + r * 2) continue;
      const color = fgColors[(colorOffset + idx) % fgColors.length];
      hex(x, y, theta, color);
    }
  },
};

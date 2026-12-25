import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'arms', label: 'Spiral Arms', min: 16, max: 90, step: 1, defaultValue: 44 },
  { type: 'slider', key: 'growth', label: 'Growth', min: 0.01, max: 0.12, step: 0.005, defaultValue: 0.05 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Triangle Spiral — thin triangular wedges fan out from the canvas center, each
 * rotated a constant angle from the last and growing in length, producing a
 * logarithmic spiral of triangles (a "golden gnomon" fan). Color cycles per wedge.
 */
// scheme-mode: semantic — bg fill + fanning triangle wedges colored from fg pool
export const triangleSpiral: PatternGenerator = {
  name: 'triangle-spiral',
  displayName: 'Triangle Spiral',
  description: 'Triangular wedges fanning in a logarithmic spiral from the center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const arms = Math.round(getParam(options, paramDefs, 'arms'));
    const growth = getParam(options, paramDefs, 'growth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2 + 4;

    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.3, 0.8 / Math.sqrt(granularity));

    // Golden-angle-ish step so wedges spread evenly; granularity widens each wedge.
    const angStep = (Math.PI * 2) / arms;
    // Base radius and per-wedge growth give the logarithmic spiral.
    let r = (Math.min(width, height) * 0.06) * granularity;
    const halfWidth = angStep * 0.62;

    // Bound the wedge count by canvas area.
    const maxWedges = Math.min(width * height, 4000);

    // Always draw a central seed triangle so 64×64 is non-empty.
    let theta = 0;
    let idx = 0;
    let count = 0;
    while (r < maxR && count < maxWedges) {
      count++;
      // Consume rand() unconditionally for PRNG stability.
      const _u = rand();
      void _u;

      const rOuter = r * (1 + growth);
      const a0 = theta - halfWidth;
      const a1 = theta + halfWidth;
      // Wedge: apex near the inner radius, base on the outer arc.
      const ix = cx + Math.cos(theta) * r * 0.5;
      const iy = cy + Math.sin(theta) * r * 0.5;
      const o0x = cx + Math.cos(a0) * rOuter;
      const o0y = cy + Math.sin(a0) * rOuter;
      const o1x = cx + Math.cos(a1) * rOuter;
      const o1y = cy + Math.sin(a1) * rOuter;

      ctx.beginPath();
      ctx.moveTo(ix, iy);
      ctx.lineTo(o0x, o0y);
      ctx.lineTo(o1x, o1y);
      ctx.closePath();
      ctx.fillStyle = fgColors[(colorOffset + idx) % fgColors.length];
      ctx.fill();
      ctx.strokeStyle = fgColors[(colorOffset + idx + 3) % fgColors.length];
      ctx.stroke();

      theta += angStep;
      r *= 1 + growth;
      idx++;
    }
  },
};

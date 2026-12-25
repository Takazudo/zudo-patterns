import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Number of zigzag teeth around each ring.
  { type: 'slider', key: 'teeth', label: 'Teeth', min: 6, max: 60, step: 1, defaultValue: 24 },
  // Tooth depth as a fraction of the ring spacing.
  { type: 'slider', key: 'depth', label: 'Zigzag Depth', min: 0.1, max: 1, step: 0.05, defaultValue: 0.5 },
];

/**
 * Radial zigzag — concentric jagged rings radiating from the center. Each ring
 * is a closed zigzag (star-like) polygon, alternating colors outward, so the
 * rings appear to pulse. Drawn outside-in (painter's order).
 */
// scheme-mode: semantic — bg + ring colors cycle from fg pool
export const radialZigzag: PatternGenerator = {
  name: 'radial-zigzag',
  displayName: 'Radial Zigzag',
  description: 'Concentric jagged zigzag rings radiating from center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const teeth = Math.round(getParam(options, paramDefs, 'teeth'));
    const depth = getParam(options, paramDefs, 'depth');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2 + 4;

    const ringStep = (maxR / 16) / granularity;
    const rings = Math.ceil(maxR / ringStep) + 1;

    const colorBase = Math.floor(rand() * fgColors.length);
    // Random angular offset per seed so the teeth don't always align to axes.
    const aOff = rand() * Math.PI * 2;

    // Draw outermost ring first as a filled disc, then carve inward by
    // overlaying smaller filled zigzag rings — back-to-front painter order.
    for (let ri = rings; ri >= 1; ri--) {
      const rOuter = ri * ringStep;
      ctx.fillStyle = fgColors[wrapIndex(colorBase + ri, fgColors.length)];
      ctx.beginPath();
      const segs = teeth * 2;
      for (let s = 0; s <= segs; s++) {
        const ang = aOff + (s / segs) * Math.PI * 2;
        // Alternate between outer radius and an indented radius → zigzag.
        const r = (s % 2 === 0) ? rOuter : rOuter - ringStep * depth;
        const px = cx + Math.cos(ang) * r;
        const py = cy + Math.sin(ang) * r;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};

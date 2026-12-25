import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  {
    key: 'stripeWidth',
    label: 'Stripe Width (Granularity)',
    type: 'slider',
    min: 4,
    max: 80,
    step: 1,
    defaultValue: 24,
  },
  {
    key: 'colorCount',
    label: 'Color Count',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates which fg colors start the band cycle.
  },
  {
    key: 'mirrorDirection',
    label: 'Mirror Direction',
    type: 'toggle',
    // 0 = upper-left to lower-right (x+y), 1 = upper-right to lower-left (x-y)
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Diamond Stripes — diagonal alternating-color rhombus bands running at 45°.
 * Each band is a parallelogram-shaped stripe cycling through fg colors,
 * creating a diagonal striped effect built from diamond geometry.
 */
// scheme-mode: semantic
export const diamondStripes: PatternGenerator = {
  name: 'diamond-stripes',
  displayName: 'Diamond Stripes',
  description: 'Diagonal alternating-color rhombus bands — 45° stripes from diamond geometry',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const stripeWidth = Math.max(4, Math.max(width, height) / getParam(options, paramDefs, 'stripeWidth'));
    const colorCount = Math.min(getParam(options, paramDefs, 'colorCount'), fgColors.length);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const mirrorDirection = getParam(options, paramDefs, 'mirrorDirection');

    // Diamond stripes are diagonal bands. Direction: 0 = upper-left to lower-right (d=x+y), 1 = mirrored (d=x+(height-y)).
    // We define bands by the diagonal coordinate d / stripeWidth.
    // Each band is a solid-filled strip across the diagonal.
    // We draw as tall parallelograms sweeping across canvas.
    const span = width + height;
    // Anchor the diagonal band phase about the canvas diagonal center — see pattern-spec §"Granularity Root Point".
    // The canvas center maps to d = (width+height)/2; use centeredGridOrigin on the diagonal span.
    const { ox: od } = centeredGridOrigin(span, span, stripeWidth);
    const numBands = Math.ceil(span / stripeWidth) + 4;

    for (let i = -2; i < numBands; i++) {
      const d0 = i * stripeWidth + od;        // distance along diagonal at band start
      const d1 = (i + 1) * stripeWidth + od;  // distance at band end

      const colorIdx = wrapIndex(colorOffset + i, colorCount);
      ctx.fillStyle = fgColors[colorIdx % fgColors.length];

      // Points where the band intersects the canvas edges
      // Diagonal coordinate d = x + y
      // Top edge (y=0): x = d       → clipped to [0, width]
      // Left edge (x=0): y = d      → clipped to [0, height]
      // Bottom edge (y=height): x = d - height → clipped
      // Right edge (x=width): y = d - width → clipped
      ctx.beginPath();

      // Four corners of the parallelogram band
      // band start (d = d0) going from top-left to bottom-right
      // band end (d = d1)
      // We trace the band as a polygon:
      // top-right corner of band start side → bottom-left of band end side
      const p0 = mirrorDirection ? bandEdgePointsMirrored(d0, width, height) : bandEdgePoints(d0, width, height);
      const p1 = mirrorDirection ? bandEdgePointsMirrored(d1, width, height) : bandEdgePoints(d1, width, height);

      if (p0.length < 2 || p1.length < 2) continue;

      // Draw polygon: p0 points forward, p1 points reversed
      ctx.moveTo(p0[0].x, p0[0].y);
      for (let k = 1; k < p0.length; k++) ctx.lineTo(p0[k].x, p0[k].y);
      for (let k = p1.length - 1; k >= 0; k--) ctx.lineTo(p1[k].x, p1[k].y);
      ctx.closePath();
      ctx.fill();
    }
  },
};

/**
 * Returns the 1 or 2 points where diagonal line d = x + y intersects the
 * canvas boundary [0,width] x [0,height], ordered top-to-right.
 */
function bandEdgePoints(
  d: number,
  width: number,
  height: number,
): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];

  // Top edge: y=0, x=d
  if (d >= 0 && d <= width) pts.push({ x: d, y: 0 });
  // Right edge: x=width, y=d-width
  const ry = d - width;
  if (ry >= 0 && ry <= height) pts.push({ x: width, y: ry });
  // Bottom edge: y=height, x=d-height
  const bx = d - height;
  if (bx >= 0 && bx <= width) pts.push({ x: bx, y: height });
  // Left edge: x=0, y=d
  if (d >= 0 && d <= height) pts.push({ x: 0, y: d });

  return pts;
}

/**
 * Mirrored variant: diagonal line d = x + (height - y), i.e. upper-right to lower-left.
 * Substituting y' = height - y maps this to d = x + y' on a vertically-flipped canvas.
 */
function bandEdgePointsMirrored(
  d: number,
  width: number,
  height: number,
): Array<{ x: number; y: number }> {
  // Get points in the flipped coordinate system (d = x + y', y' = height - y)
  const pts = bandEdgePoints(d, width, height);
  // Flip y' back to y = height - y'
  return pts.map((p) => ({ x: p.x, y: height - p.y }));
}

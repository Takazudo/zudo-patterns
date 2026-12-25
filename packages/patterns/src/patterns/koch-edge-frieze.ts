import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
    modulationProfile: 'structural',
  },
  {
    key: 'bands',
    label: 'Frieze Bands',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'amplitude',
    label: 'Peak Amplitude',
    type: 'slider',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_DEPTH = 6;

/**
 * Recursively replace a line segment with the Koch generator (4 segments with a
 * triangular bump), accumulating the resulting polyline points.
 */
function kochSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  depth: number,
  amp: number,
  out: Array<[number, number]>,
): void {
  if (depth === 0) {
    out.push([bx, by]);
    return;
  }
  const dx = bx - ax;
  const dy = by - ay;
  const p1x = ax + dx / 3;
  const p1y = ay + dy / 3;
  const p2x = ax + (2 * dx) / 3;
  const p2y = ay + (2 * dy) / 3;
  // Apex of the bump, perpendicular to the segment, scaled by amplitude.
  const mx = (p1x + p2x) / 2;
  const my = (p1y + p2y) / 2;
  const px = -dy;
  const py = dx;
  const plen = Math.hypot(px, py) || 1;
  const h = (Math.hypot(dx, dy) / 3) * (Math.sqrt(3) / 2) * (amp * 2);
  const apexX = mx + (px / plen) * h;
  const apexY = my + (py / plen) * h;
  kochSegment(ax, ay, p1x, p1y, depth - 1, amp, out);
  kochSegment(p1x, p1y, apexX, apexY, depth - 1, amp, out);
  kochSegment(apexX, apexY, p2x, p2y, depth - 1, amp, out);
  kochSegment(p2x, p2y, bx, by, depth - 1, amp, out);
}

// scheme-mode: semantic — bg fill + stacked Koch frieze lines from fg pool
export const kochEdgeFrieze: PatternGenerator = {
  name: 'koch-edge-frieze',
  displayName: 'Koch Edge Frieze',
  description: 'Stacked horizontal Koch curves forming a frieze of self-similar crystalline ridges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const bands = Math.max(2, Math.round(getParam(options, paramDefs, 'bands')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const depth = Math.max(
      1,
      Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );

    ctx.lineWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const bandH = height / bands;
    const colorBase = Math.floor(colorStart);

    for (let b = 0; b < bands; b++) {
      const baseY = (b + 0.6) * bandH;
      const out: Array<[number, number]> = [[0, baseY]];
      // Alternate bump direction by flipping amplitude sign per band.
      const amp = b % 2 === 0 ? amplitude : -amplitude;
      kochSegment(0, baseY, width, baseY, depth, amp, out);
      ctx.strokeStyle = fgColors[(colorBase + b) % fgColors.length];
      ctx.beginPath();
      for (let i = 0; i < out.length; i++) {
        if (i === 0) ctx.moveTo(out[i][0], out[i][1]);
        else ctx.lineTo(out[i][0], out[i][1]);
      }
      ctx.stroke();
    }
  },
};

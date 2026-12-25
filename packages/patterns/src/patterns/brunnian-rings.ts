import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
];

/**
 * Draw a Borromean three-ring unit at (cx, cy) with given radius.
 * The three rings are arranged cyclically, each pair appearing to interlock.
 */
function drawBorromeanUnit(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  ringWidth: number,
  colors: string[],
  bg: string,
): void {
  const gapW = ringWidth + 3;
  const offset = radius * 0.5;

  // Three ring centers arranged in a triangle
  const ringCenters = [
    { x: cx, y: cy - offset * 0.8 },              // top ring
    { x: cx - offset * 0.7, y: cy + offset * 0.4 }, // bottom-left
    { x: cx + offset * 0.7, y: cy + offset * 0.4 }, // bottom-right
  ];

  // Draw order: ring 0 under ring 1, ring 1 under ring 2, ring 2 under ring 0 (cyclic)
  // Under pass for all rings
  for (let i = 0; i < 3; i++) {
    const rc = ringCenters[i];
    ctx.beginPath();
    ctx.arc(rc.x, rc.y, radius, 0, Math.PI * 2);
    ctx.strokeStyle = colors[i % colors.length];
    ctx.lineWidth = ringWidth;
    ctx.stroke();
  }

  // Over pass with gap: ring i goes over ring (i-1+3)%3
  for (let i = 0; i < 3; i++) {
    const overRing = ringCenters[i];
    const overColor = colors[i % colors.length];

    // Only redraw the arc portions that are "over" the previous ring
    // Simplified: draw a clip region around the crossing zone
    // We approximate by drawing a short arc arc over the intersection
    const underRingIdx = (i + 2) % 3;
    const underRing = ringCenters[underRingIdx];

    // Angle range around the intersection with the under ring
    const dx = underRing.x - overRing.x;
    const dy = underRing.y - overRing.y;
    const angleToUnder = Math.atan2(dy, dx);

    // Draw gap then color over a small arc sector (the crossing region)
    const arcSpan = Math.PI * 0.35;

    ctx.beginPath();
    ctx.arc(overRing.x, overRing.y, radius, angleToUnder - arcSpan, angleToUnder + arcSpan);
    ctx.strokeStyle = bg;
    ctx.lineWidth = gapW;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(overRing.x, overRing.y, radius, angleToUnder - arcSpan, angleToUnder + arcSpan);
    ctx.strokeStyle = overColor;
    ctx.lineWidth = ringWidth;
    ctx.stroke();
  }
}

// scheme-mode: semantic
export const brunnianRings: PatternGenerator = {
  name: 'brunnian-rings',
  displayName: 'Brunnian Ring Chain',
  description: 'Borromean-style ring triples linked so no two actually clasp yet none falls free, chained across the canvas into a cooperative interlocked mesh.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringWidth = getParam(options, paramDefs, 'ringWidth') / granularity;

    const unitSize = Math.max(24, 90 / granularity);
    const radius = unitSize * 0.38;

    const cols = Math.ceil(width / unitSize) + 4;
    const rows = Math.ceil(height / unitSize) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * unitSize + unitSize / 2;
        const cy = row * unitSize + unitSize / 2;
        if (cx < -unitSize || cx > width + unitSize || cy < -unitSize || cy > height + unitSize) continue;

        // Pick 3 colors cycling from fgColors
        const baseIdx = ((row * 3 + col) % fgColors.length + fgColors.length) % fgColors.length;
        const ringColors = [
          fgColors[baseIdx % fgColors.length],
          fgColors[(baseIdx + 1) % fgColors.length],
          fgColors[(baseIdx + 2) % fgColors.length],
        ];

        drawBorromeanUnit(ctx, cx, cy, radius, ringWidth, ringColors, bg);
      }
    }
  },
};

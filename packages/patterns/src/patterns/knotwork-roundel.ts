import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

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
    key: 'crossingCount',
    label: 'Crossing Count',
    min: 4,
    max: 12,
    step: 2,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
];

/**
 * Draw a circular interlace roundel — a closed band looping around a central void
 * with alternating over/under crossings, like a Celtic disc brooch.
 */
function drawRoundel(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  crossings: number,
  bandWidth: number,
  bandColor: string,
  bg: string,
): void {
  const innerR = outerR - bandWidth * 1.5;
  if (innerR < 2) return;

  const midR = (innerR + outerR) / 2;
  const gapW = bandWidth + 3;

  // The interlace band is drawn as two concentric paths that weave over/under
  // at crossing points. We simulate this with alternating arc segments.

  const numCross = Math.max(4, crossings);
  const angleStep = (Math.PI * 2) / (numCross * 2); // 2 segments per crossing pair

  interface ArcSeg {
    startAngle: number;
    endAngle: number;
    isOver: boolean;
    radius: number;
  }

  const segs: ArcSeg[] = [];

  // Two interleaved loops going around the circle
  for (let loop = 0; loop < 2; loop++) {
    const loopOffset = loop * angleStep;
    for (let i = 0; i < numCross; i++) {
      const a1 = loopOffset + i * angleStep * 2;
      const a2 = loopOffset + (i + 1) * angleStep * 2;
      const isOver = (i + loop) % 2 === 0;
      // Alternate between inner and outer radii for weaving effect
      const r = isOver ? outerR - bandWidth * 0.3 : outerR - bandWidth;
      segs.push({ startAngle: a1, endAngle: a2, isOver, radius: r });
    }
  }

  const underSegs = segs.filter((s) => !s.isOver);
  const overSegs = segs.filter((s) => s.isOver);

  // Draw the base band circle
  ctx.beginPath();
  ctx.arc(cx, cy, midR, 0, Math.PI * 2);
  ctx.strokeStyle = bandColor;
  ctx.lineWidth = bandWidth;
  ctx.stroke();

  // Draw under segments
  for (const s of underSegs) {
    ctx.beginPath();
    ctx.arc(cx, cy, s.radius, s.startAngle, s.endAngle);
    ctx.strokeStyle = bandColor;
    ctx.lineWidth = bandWidth;
    ctx.stroke();
  }

  // Draw over segments with gap
  for (const s of overSegs) {
    ctx.beginPath();
    ctx.arc(cx, cy, s.radius, s.startAngle, s.endAngle);
    ctx.strokeStyle = bg;
    ctx.lineWidth = gapW;
    ctx.stroke();
  }
  for (const s of overSegs) {
    ctx.beginPath();
    ctx.arc(cx, cy, s.radius, s.startAngle, s.endAngle);
    ctx.strokeStyle = bandColor;
    ctx.lineWidth = bandWidth;
    ctx.stroke();
  }

  // Draw central void (bg circle)
  if (innerR > 1) {
    ctx.beginPath();
    ctx.arc(cx, cy, innerR * 0.85, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();
  }
}

// scheme-mode: minimal-2
export const knotworkRoundel: PatternGenerator = {
  name: 'knotwork-roundel',
  displayName: 'Knotwork Roundel Grid',
  description: 'Circular interlace roundels set in a grid, a closed band looping around a central void with even over-under crossings like a Celtic disc brooch.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const crossings = Math.round(getParam(options, paramDefs, 'crossingCount'));
    const bandWidth = getParam(options, paramDefs, 'bandWidth') / granularity;

    const bandColor = fgColors[0 % fgColors.length];
    const cellSize = Math.max(20, 80 / granularity);
    const radius = cellSize * 0.42;
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + ox + cellSize / 2;
        const cy = row * cellSize + oy + cellSize / 2;
        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) continue;
        drawRoundel(ctx, cx, cy, radius, crossings, bandWidth, bandColor, bg);
      }
    }
  },
};

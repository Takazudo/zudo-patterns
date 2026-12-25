import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Arch count is the granularity control (B-type): more arches = deeper nested tunnel.
  {
    key: 'archCount',
    label: 'Arch Count',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    key: 'granularity',
    label: 'Granularity',
    type: 'slider',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  // Per-arch downward drop offset, fraction of canvas height.
  {
    key: 'dropOffset',
    label: 'Drop Offset',
    type: 'slider',
    min: 0.01,
    max: 0.1,
    step: 0.005,
    defaultValue: 0.045,
  },
  // Per-arch darkening step (receding = darker).
  {
    key: 'depthDarken',
    label: 'Depth Darken',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.12,
  },
  // How much each nested arch shrinks toward the vanishing point.
  {
    key: 'shrink',
    label: 'Shrink Per Layer',
    type: 'slider',
    min: 0.03,
    max: 0.16,
    step: 0.005,
    defaultValue: 0.08,
  },
];

/**
 * Stacked Arches — nested round-topped arches receding into depth with drop shadows.
 *
 * Concentric arch silhouettes recede toward a vanishing point; each inner arch is
 * offset down and darker, with a thin shadow gap between layers, like a stack of
 * cut-paper archways forming a tunnel. Drawn back (largest, darkest) to front.
 */
// scheme-mode: semantic — bg + per-depth nested arch colors (darkened) from fg pool
export const stackedArches: PatternGenerator = {
  name: 'stacked-arches',
  displayName: 'Stacked Arches',
  description: 'Nested arches receding into depth, each inner arch dropped lower and shaded darker with a shadow gap, like cut-paper archways forming a tunnel',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const archCount = Math.max(2, Math.round(getParam(options, paramDefs, 'archCount') * granularity));
    const dropOffset = getParam(options, paramDefs, 'dropOffset') * height;
    const depthDarken = getParam(options, paramDefs, 'depthDarken');
    const shrink = getParam(options, paramDefs, 'shrink');

    const shadowGap = Math.max(1, Math.min(width, height) * 0.014);

    // Seeded horizontal drift of the vanishing point + a color pick per layer.
    const colorIdx: number[] = [];
    const drift: number[] = [];
    for (let i = 0; i < archCount; i++) {
      colorIdx.push(Math.floor(rand() * fgColors.length));
      drift.push((rand() * 2 - 1) * width * 0.04);
    }

    // Draw back (i=0, largest, darkest, farthest) to front (i=last, smallest, nearest).
    for (let i = 0; i < archCount; i++) {
      const depthFactor = (archCount - 1 - i) / Math.max(1, archCount - 1);
      const color = fgColors[colorIdx[i] % fgColors.length];

      // Each nested arch shrinks and drops toward the vanishing point.
      const scale = Math.max(0.04, 1 - i * shrink);
      const archW = width * scale;
      const archH = height * scale;
      const cx = width / 2 + drift[i] * (1 - scale);
      const topY = height * 0.5 - archH * 0.5 + i * dropOffset;

      const seamColor = darken(color, Math.min(0.85, depthDarken + depthFactor * depthDarken + 0.22));
      ctx.fillStyle = seamColor;
      drawArch(ctx, cx, topY - shadowGap, archW, archH, height);

      ctx.fillStyle = darken(color, depthFactor * depthDarken);
      drawArch(ctx, cx, topY, archW, archH, height);
    }
  },
};

function drawArch(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  archW: number,
  archH: number,
  canvasH: number,
): void {
  const halfW = archW / 2;
  const left = cx - halfW;
  const right = cx + halfW;
  // Semicircular crown radius = half the arch width; legs drop to the floor.
  const crownR = halfW;
  const crownCY = topY + crownR;

  ctx.beginPath();
  ctx.moveTo(left, canvasH);
  ctx.lineTo(left, crownCY);
  ctx.arc(cx, crownCY, crownR, Math.PI, 0, false);
  ctx.lineTo(right, canvasH);
  ctx.closePath();
  ctx.fill();
}

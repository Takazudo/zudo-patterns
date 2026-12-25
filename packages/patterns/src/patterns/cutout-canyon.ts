import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Layer count is the granularity control (B-type): more cut layers = deeper canyon.
  {
    key: 'layerCount',
    label: 'Layer Count',
    type: 'slider',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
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
  // Per-layer inward narrowing of the canyon gap, fraction of canvas width.
  {
    key: 'inset',
    label: 'Wall Inset',
    type: 'slider',
    min: 0.01,
    max: 0.08,
    step: 0.005,
    defaultValue: 0.035,
  },
  // Per-layer darkening step (deeper into the canyon = darker).
  {
    key: 'depthDarken',
    label: 'Depth Darken',
    type: 'slider',
    min: 0,
    max: 0.45,
    step: 0.02,
    defaultValue: 0.18,
  },
  // Jaggedness of the canyon wall edge, fraction of canvas width.
  {
    key: 'wallRoughness',
    label: 'Wall Roughness',
    type: 'slider',
    min: 0.01,
    max: 0.12,
    step: 0.005,
    defaultValue: 0.05,
  },
];

/**
 * Cutout Canyon — canyon walls as stacked cut layers receding into a chasm.
 *
 * Pairs of left/right wall silhouettes step inward and darker layer by layer, with
 * a thin shadow seam between cuts, like looking down into a paper-relief canyon.
 * Drawn back (outermost, darkest, farthest down) to front (innermost rim).
 */
// scheme-mode: semantic — bg + per-depth canyon wall colors (darkened) from fg pool
export const cutoutCanyon: PatternGenerator = {
  name: 'cutout-canyon',
  displayName: 'Cutout Canyon',
  description: 'Canyon walls as stacked cut-paper layers stepping inward and darker into a chasm, with shadow seams between layers for relief depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const layerCount = Math.max(2, Math.round(getParam(options, paramDefs, 'layerCount') * granularity));
    const inset = getParam(options, paramDefs, 'inset') * width;
    const depthDarken = getParam(options, paramDefs, 'depthDarken');
    const wallRoughness = getParam(options, paramDefs, 'wallRoughness') * width;

    const shadowGap = Math.max(1, width * 0.012);

    type Wall = { color: string; phase: number; freq: number; amp: number; gap: number };
    const walls: Wall[] = [];
    for (let i = 0; i < layerCount; i++) {
      const color = fgColors[i % fgColors.length];
      const phase = rand() * Math.PI * 2;
      const freq = 1.4 + rand() * 2.6;
      const amp = wallRoughness * (0.5 + rand());
      // Outer layer (i=0) has the widest opening; inner layers close in.
      const gap = width * 0.45 - i * inset;
      walls.push({ color, phase, freq, amp, gap });
    }

    // Draw back (i=0, outermost wall, darkest) to front (i=last, innermost rim, brightest).
    for (let i = 0; i < layerCount; i++) {
      const w = walls[i];
      const depthFactor = (layerCount - 1 - i) / Math.max(1, layerCount - 1);
      const centerGap = Math.max(width * 0.03, w.gap);

      // Seam: a darker rim drawn first, extending inward past the wall edge so a
      // thin shadow line shows at the canyon rim once the lighter wall covers it.
      const seamColor = darken(w.color, Math.min(0.88, depthDarken + depthFactor * depthDarken + 0.2));
      ctx.fillStyle = seamColor;
      drawWalls(ctx, width, height, w, centerGap, shadowGap);

      ctx.fillStyle = darken(w.color, depthFactor * depthDarken);
      drawWalls(ctx, width, height, w, centerGap, 0);
    }
  },
};

function drawWalls(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  w: { phase: number; freq: number; amp: number },
  centerGap: number,
  inwardShift: number,
): void {
  const cx = width / 2;
  const steps = Math.max(16, Math.ceil(height / 4));
  const half = centerGap / 2;

  // Left wall: fills from x=0 to the left rim edge (which jitters with depth).
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, height);
  for (let s = steps; s >= 0; s--) {
    const y = (s / steps) * height;
    const ph = (y / height) * Math.PI * 2 * w.freq + w.phase;
    const edge = cx - half + inwardShift + Math.sin(ph) * w.amp;
    ctx.lineTo(edge, y);
  }
  ctx.closePath();
  ctx.fill();

  // Right wall: mirror, fills from the right rim edge to x=width.
  ctx.beginPath();
  ctx.moveTo(width, 0);
  ctx.lineTo(width, height);
  for (let s = steps; s >= 0; s--) {
    const y = (s / steps) * height;
    const ph = (y / height) * Math.PI * 2 * w.freq + w.phase + Math.PI;
    const edge = cx + half - inwardShift + Math.sin(ph) * w.amp;
    ctx.lineTo(edge, y);
  }
  ctx.closePath();
  ctx.fill();
}

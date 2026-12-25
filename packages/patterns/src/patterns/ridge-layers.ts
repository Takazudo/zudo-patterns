import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Ridge count is the granularity control (B-type): more ridges = denser mountain stack.
  {
    key: 'ridgeCount',
    label: 'Ridge Count',
    type: 'slider',
    min: 4,
    max: 16,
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
  // Per-ridge downward drop offset, fraction of canvas height.
  {
    key: 'dropOffset',
    label: 'Drop Offset',
    type: 'slider',
    min: 0.02,
    max: 0.12,
    step: 0.005,
    defaultValue: 0.06,
  },
  // Per-ridge darkening step (farther ridge = darker).
  {
    key: 'depthDarken',
    label: 'Depth Darken',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.14,
  },
  // Jagged ridge-line amplitude, fraction of canvas height.
  {
    key: 'ridgeAmplitude',
    label: 'Ridge Amplitude',
    type: 'slider',
    min: 0.04,
    max: 0.28,
    step: 0.01,
    defaultValue: 0.13,
  },
];

/**
 * Ridge Layers — jagged mountain ridge-lines stacked with shadow gaps.
 *
 * Sharp sawtooth ridge silhouettes recede into haze: each successive ridge sits
 * lower and darker than the one in front, separated by a thin shadow gap, like
 * layered cut-paper mountains. Drawn back (farthest, darkest) to front.
 */
// scheme-mode: semantic — bg + per-depth ridge silhouette colors (darkened) from fg pool
export const ridgeLayers: PatternGenerator = {
  name: 'ridge-layers',
  displayName: 'Ridge Layers',
  description: 'Jagged mountain ridge-lines stacked back-to-front with shadow gaps, each receding ridge dropped lower and darker like layered cut paper',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const ridgeCount = Math.max(2, Math.round(getParam(options, paramDefs, 'ridgeCount') * granularity));
    const dropOffset = getParam(options, paramDefs, 'dropOffset') * height;
    const depthDarken = getParam(options, paramDefs, 'depthDarken');
    const ridgeAmplitude = getParam(options, paramDefs, 'ridgeAmplitude') * height;

    const shadowGap = Math.max(1, height * 0.012);

    type Ridge = { color: string; baseY: number; amp: number; peaks: number; jitter: number[] };
    const ridges: Ridge[] = [];
    for (let i = 0; i < ridgeCount; i++) {
      const color = fgColors[i % fgColors.length];
      const baseY = height * 0.2 + i * dropOffset;
      const amp = ridgeAmplitude * (0.55 + rand() * 0.9);
      const peaks = 3 + Math.floor(rand() * 5);
      // Pre-roll a jitter per peak vertex for a sharp, irregular ridge line.
      const jitter: number[] = [];
      for (let p = 0; p <= peaks; p++) jitter.push(rand());
      ridges.push({ color, baseY, amp, peaks, jitter });
    }

    // Draw back (i=0, farthest, darkest) to front (i=last, nearest, brightest).
    for (let i = 0; i < ridgeCount; i++) {
      const r = ridges[i];
      const depthFactor = (ridgeCount - 1 - i) / Math.max(1, ridgeCount - 1);

      const seamColor = darken(r.color, Math.min(0.85, depthDarken + depthFactor * depthDarken + 0.24));
      ctx.fillStyle = seamColor;
      drawRidge(ctx, width, height, r, -shadowGap);

      ctx.fillStyle = darken(r.color, depthFactor * depthDarken);
      drawRidge(ctx, width, height, r, 0);
    }
  },
};

function drawRidge(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  r: { baseY: number; amp: number; peaks: number; jitter: number[] },
  yShift: number,
): void {
  ctx.beginPath();
  ctx.moveTo(0, height);
  // Sharp sawtooth line connecting peak/valley vertices across the width.
  for (let p = 0; p <= r.peaks; p++) {
    const x = (p / r.peaks) * width;
    const updown = p % 2 === 0 ? 0 : 1;
    const y = r.baseY + yShift - updown * r.amp - r.jitter[p] * r.amp * 0.5;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(width, height);
  ctx.closePath();
  ctx.fill();
}

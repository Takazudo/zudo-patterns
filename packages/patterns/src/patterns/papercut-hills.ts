import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Layer count is the granularity control (B-type): more layers = finer relief.
  {
    key: 'layerCount',
    label: 'Layer Count',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 7,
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
  // Per-layer downward drop offset, as a fraction of canvas height.
  {
    key: 'dropOffset',
    label: 'Drop Offset',
    type: 'slider',
    min: 0.02,
    max: 0.16,
    step: 0.005,
    defaultValue: 0.07,
  },
  // Per-layer darkening step (deeper = darker), painter's algorithm.
  {
    key: 'depthDarken',
    label: 'Depth Darken',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.16,
  },
  // Hill ridge amplitude as a fraction of canvas height.
  {
    key: 'hillAmplitude',
    label: 'Hill Amplitude',
    type: 'slider',
    min: 0.04,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
];

/**
 * Papercut Hills — layered rolling-hill silhouettes stacked like laser-cut paper.
 *
 * Each successive hill layer sits lower and darker than the one in front, with a
 * thin shadow gap between layers, producing a paper-diorama depth cue. Drawn
 * back-to-front (darkest/farthest first). Each layer is a sine-summed ridge whose
 * crests vary per layer via the seeded PRNG.
 */
// scheme-mode: semantic — bg + per-depth hill silhouette colors (darkened) from fg pool
export const papercutHills: PatternGenerator = {
  name: 'papercut-hills',
  displayName: 'Papercut Hills',
  description: 'Layered rolling-hill silhouettes stacked back-to-front like cut paper, each receding layer dropped lower and shaded darker for depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const layerCount = Math.max(2, Math.round(getParam(options, paramDefs, 'layerCount') * granularity));
    const dropOffset = getParam(options, paramDefs, 'dropOffset') * height;
    const depthDarken = getParam(options, paramDefs, 'depthDarken');
    const hillAmplitude = getParam(options, paramDefs, 'hillAmplitude') * height;

    const shadowGap = Math.max(1, height * 0.012);

    // Pre-roll per-layer ridge params so the PRNG stream is consumed uniformly.
    type Ridge = { color: string; phase: number; freq: number; amp: number; baseY: number };
    const ridges: Ridge[] = [];
    for (let i = 0; i < layerCount; i++) {
      const color = fgColors[i % fgColors.length];
      const phase = rand() * Math.PI * 2;
      const freq = 1.2 + rand() * 2.2;
      const amp = hillAmplitude * (0.6 + rand() * 0.8);
      // Back layers (i=0) sit highest; front layers drop down cumulatively.
      const baseY = height * 0.28 + i * dropOffset;
      ridges.push({ color, phase, freq, amp, baseY });
    }

    // Draw back (i=0, farthest, darkest) to front (i=last, brightest/nearest).
    for (let i = 0; i < layerCount; i++) {
      const r = ridges[i];
      const depthFactor = (layerCount - 1 - i) / Math.max(1, layerCount - 1);

      // Thin shadow gap behind each layer (a darker band) reinforces the cut-paper seam.
      const seamColor = darken(r.color, Math.min(0.85, depthDarken + depthFactor * depthDarken + 0.25));
      ctx.fillStyle = seamColor;
      drawHill(ctx, width, height, r, -shadowGap);

      const fillColor = darken(r.color, depthFactor * depthDarken);
      ctx.fillStyle = fillColor;
      drawHill(ctx, width, height, r, 0);
    }
  },
};

function drawHill(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  r: { phase: number; freq: number; amp: number; baseY: number },
  yShift: number,
): void {
  const steps = Math.max(16, Math.ceil(width / 4));
  ctx.beginPath();
  ctx.moveTo(0, height);
  for (let s = 0; s <= steps; s++) {
    const x = (s / steps) * width;
    const t = (x / width) * Math.PI * 2 * r.freq + r.phase;
    const y =
      r.baseY +
      yShift +
      Math.sin(t) * r.amp * 0.6 +
      Math.sin(t * 0.5 + r.phase) * r.amp * 0.4;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(width, height);
  ctx.closePath();
  ctx.fill();
}

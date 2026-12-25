import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // stripeCount: B-type granularity control; granularity:true marks the oversample key. More stripes = thinner bands.
  { type: 'slider', key: 'stripeCount', label: 'Stripe Count (Granularity)', min: 4, max: 48, step: 1, defaultValue: 18, granularity: true },
  // maxOffset: max chromatic split displacement in px for the deepest stripe. (pgen#2904)
  { type: 'slider', key: 'maxOffset', label: 'Max Channel Offset', min: 1, max: 18, step: 0.5, defaultValue: 8 },
  // channels: number of offset color-channel copies per stripe (the split count).
  { type: 'slider', key: 'channels', label: 'Channel Copies', min: 2, max: 4, step: 1, defaultValue: 2, advanced: true },
  // ghostAlpha: opacity of each offset channel copy.
  { type: 'slider', key: 'ghostAlpha', label: 'Channel Alpha', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
];

/**
 * Chroma Split Stripes — diagonal stripes split into offset color-channel
 * copies. Each stripe gets a per-stripe depth; the channel copies are displaced
 * along the stripe-normal by depth × maxOffset, blended with withAlpha, then the
 * crisp stripe is laid on top. The displacement IS the depth cue, so deeper
 * stripes show a wider chromatic fringe and appear to pop forward.
 */
// scheme-mode: semantic — bg + per-channel stripe colors from fg pool
export const chromaSplitStripes: PatternGenerator = {
  name: 'chroma-split-stripes',
  displayName: 'Chroma Split Stripes',
  description: 'Diagonal stripes split into offset color-channel copies for a chromatic-depth fringe',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const stripeCount = Math.max(2, Math.round(getParam(options, paramDefs, 'stripeCount')));
    const maxOffset = getParam(options, paramDefs, 'maxOffset');
    const channels = Math.max(2, Math.round(getParam(options, paramDefs, 'channels')));
    const ghostAlpha = getParam(options, paramDefs, 'ghostAlpha');

    // Diagonal stripes span the canvas diagonal so coverage is complete at any angle.
    const diag = Math.hypot(width, height);
    const stripeW = diag / stripeCount;
    const { ox } = centeredGridOrigin(width, height, stripeW);

    const cx = width / 2;
    const cy = height / 2;
    // 45° stripe direction; normal is the offset direction.
    const nx = Math.SQRT1_2;
    const ny = -Math.SQRT1_2;

    const count = Math.ceil(diag / stripeW) + 4;
    for (let i = -count; i < count; i++) {
      // Signed distance of this stripe's center line from canvas center, along the normal.
      const d = i * stripeW + ox;
      // Per-stripe depth → chromatic split width. Draw rand() BEFORE the offscreen
      // cull so the PRNG sequence does not shift with canvas size.
      const depth = rand();
      if (d < -diag / 2 - stripeW || d > diag / 2 + stripeW) continue;

      const off = depth * maxOffset;
      const crisp = fgColors[wrapIndex(i, fgColors.length)];

      // Draw the offset channel ghosts first (back), then the crisp stripe last (front).
      for (let ch = 0; ch < channels; ch++) {
        const t = channels === 1 ? 0 : ch / (channels - 1) - 0.5; // −0.5..0.5
        const sign = t * 2; // spread copies symmetrically around the crisp line
        const color = fgColors[wrapIndex(i + ch + 1, fgColors.length)];
        drawDiagStripe(ctx, cx + nx * (d + sign * off), cy + ny * (d + sign * off), nx, ny, stripeW, diag, withAlpha(color, ghostAlpha));
      }
      drawDiagStripe(ctx, cx + nx * d, cy + ny * d, nx, ny, stripeW, diag, crisp);
    }
  },
};

function drawDiagStripe(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  nx: number,
  ny: number,
  stripeW: number,
  len: number,
  color: string,
): void {
  // Stripe direction is perpendicular to the normal (nx, ny).
  const dx = -ny;
  const dy = nx;
  const half = stripeW / 2;
  const ext = len; // extend well past the canvas in the stripe direction
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(centerX - dx * ext - nx * half, centerY - dy * ext - ny * half);
  ctx.lineTo(centerX + dx * ext - nx * half, centerY + dy * ext - ny * half);
  ctx.lineTo(centerX + dx * ext + nx * half, centerY + dy * ext + ny * half);
  ctx.lineTo(centerX - dx * ext + nx * half, centerY - dy * ext + ny * half);
  ctx.closePath();
  ctx.fill();
}

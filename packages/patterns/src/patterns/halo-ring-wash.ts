import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of concentric soft halo rings radiating from the center.
  { type: 'slider', key: 'rings', label: 'Rings', min: 3, max: 16, step: 1, defaultValue: 7 },
  // Peak opacity of each glowing ring.
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.05, max: 0.4, step: 0.05, defaultValue: 0.18 },
  // Relative thickness of each ring's bright band (0.1 = thin, 1 = fat).
  { type: 'slider', key: 'thickness', label: 'Ring Thickness', min: 0.1, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
  // Granularity multiplies the ring count for a finer halo.
  granularityParam({ label: 'Ring Density' }),
];

/**
 * Halo Ring Wash — concentric soft rings of light radiating outward from the
 * canvas center, each a faint glowing band over a calm base, like ripples of
 * luminance. A serene centered backdrop drawing the eye inward.
 */
// scheme-mode: semantic — bg base with concentric glow rings from the fg pool
export const haloRingWash: PatternGenerator = {
  name: 'halo-ring-wash',
  displayName: 'Halo Ring Wash',
  description: 'Concentric soft rings of light radiating from the center like ripples of luminance',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ringsBase = getParam(options, paramDefs, 'rings');
    const glow = getParam(options, paramDefs, 'glow');
    const thickness = getParam(options, paramDefs, 'thickness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.sqrt(width * width + height * height) / 2;
    // Granularity scales the ring count — granularity drives the radial scale.
    const rings = Math.max(2, Math.round(ringsBase * granularity));
    const ringGap = maxR / rings;
    const bandHalf = (ringGap * thickness) / 2;

    // Seeded color offset so the ring hues rotate per seed (consume rand() always).
    const colorStart = Math.floor(rand() * fgColors.length);

    // Draw outermost first so inner rings layer on top (center stays brightest).
    for (let i = rings - 1; i >= 0; i--) {
      const r = ringGap * (i + 1);
      const color = fgColors[(colorStart + i) % fgColors.length];
      const rLo = Math.max(0, r - bandHalf);
      const rHi = r + bandHalf;
      const grad = ctx.createRadialGradient(cx, cy, rLo, cx, cy, rHi);
      grad.addColorStop(0, withAlpha(color, 0));
      grad.addColorStop(0.5, withAlpha(color, glow));
      grad.addColorStop(1, withAlpha(color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, rHi, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

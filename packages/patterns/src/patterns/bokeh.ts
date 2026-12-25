import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base number of soft light discs scattered over the field (scaled by granularity²).
  { type: 'slider', key: 'discCount', label: 'Disc Count', min: 8, max: 60, step: 1, defaultValue: 24 },
  // Maximum disc radius as a fraction of the canvas min dimension.
  { type: 'slider', key: 'maxSize', label: 'Max Disc Size', min: 0.05, max: 0.4, step: 0.01, defaultValue: 0.18 },
  // Peak opacity of each glowing disc.
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.05, max: 0.6, step: 0.05, defaultValue: 0.3, advanced: true },
  // Granularity multiplies the disc count (count-based pattern: base * g²).
  granularityParam({ label: 'Density' }),
];

/**
 * Bokeh — soft, out-of-focus circles of light scattered over a calm base, each a
 * radial glow that fades to transparent at the rim. Evokes blurred background
 * lights from a wide-aperture lens, layered for a gentle dreamy depth.
 */
// scheme-mode: semantic — bg base with glowing discs drawn from the fg pool
export const bokeh: PatternGenerator = {
  name: 'bokeh',
  displayName: 'Bokeh',
  description: 'Soft out-of-focus circles of light scattered over a calm base, each fading to transparent at the rim',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const discCountBase = getParam(options, paramDefs, 'discCount');
    const maxSize = getParam(options, paramDefs, 'maxSize');
    const glow = getParam(options, paramDefs, 'glow');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    // Count-based pattern: density scales with granularity squared.
    const discCount = Math.max(1, Math.round(discCountBase * granularity * granularity));
    const maxRadius = minDim * maxSize;

    // Pre-generate disc params (consume rand() unconditionally for PRNG stability),
    // then draw back-to-front: largest, faintest first so smaller bright ones sit on top.
    type Disc = { x: number; y: number; r: number; color: string; alpha: number };
    const discs: Disc[] = [];
    for (let i = 0; i < discCount; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const r = maxRadius * (0.25 + rand() * 0.75);
      const colorIdx = Math.floor(rand() * fgColors.length);
      const color = fgColors[colorIdx % fgColors.length];
      const alpha = glow * (0.4 + rand() * 0.6);
      discs.push({ x, y, r, color, alpha });
    }
    discs.sort((a, b) => b.r - a.r);

    for (const disc of discs) {
      const grad = ctx.createRadialGradient(disc.x, disc.y, 0, disc.x, disc.y, disc.r);
      // Soft-edged disc: bright-ish center, slight rim brightening, transparent edge.
      grad.addColorStop(0, withAlpha(disc.color, disc.alpha * 0.7));
      grad.addColorStop(0.75, withAlpha(disc.color, disc.alpha));
      grad.addColorStop(1, withAlpha(disc.color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(disc.x, disc.y, disc.r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

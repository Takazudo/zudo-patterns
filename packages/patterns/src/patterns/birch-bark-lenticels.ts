import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Number of horizontal bark bands stacked up the trunk. Granularity scales it.
    key: 'barkBands',
    label: 'Bark Bands',
    type: 'slider',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    // Density of the dark lenticel dashes scattered along each band.
    key: 'lenticelDensity',
    label: 'Lenticel Density',
    type: 'slider',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    // Typical horizontal length of a lenticel streak relative to band height.
    key: 'lenticelLength',
    label: 'Lenticel Length',
    type: 'slider',
    min: 0.3,
    max: 4,
    step: 0.1,
    defaultValue: 1.6,
  },
  {
    // Strength of the papery vertical grain mottling across the bark surface.
    key: 'grain',
    label: 'Bark Grain',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.2,
  },
];

/**
 * Birch Bark Lenticels — the papery bark of a birch trunk: pale horizontal
 * bands peeling along their lower edge, peppered with the characteristic dark
 * elongated lenticel dashes and softened by a vertical papery grain. A
 * botanical bark texture distinct from concentric tree rings or leaf veining.
 */
// scheme-mode: semantic — bg + bark bands / lenticels / grain from fg pool
export const birchBarkLenticels: PatternGenerator = {
  name: 'birch-bark-lenticels',
  displayName: 'Birch Bark Lenticels',
  description:
    'Papery birch trunk bark in peeling horizontal bands stippled with dark lenticel dashes and a vertical wood grain',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const barkBands = Math.max(2, Math.round(getParam(options, paramDefs, 'barkBands') / granularity));
    const lenticelDensity = getParam(options, paramDefs, 'lenticelDensity');
    const lenticelLength = getParam(options, paramDefs, 'lenticelLength');
    const grain = getParam(options, paramDefs, 'grain');

    const noise = createNoise2D(rand);
    const bandHeight = height / barkBands;

    // 1) Paint pale bark bands top-to-bottom; each band slightly tinted from the pool.
    for (let b = -1; b <= barkBands; b++) {
      const y = b * bandHeight;
      const colorIdx = Math.floor(rand() * fgColors.length);
      const bandColor = fgColors[colorIdx % fgColors.length];
      ctx.fillStyle = bandColor;
      ctx.fillRect(0, y, width, bandHeight + 1);

      // Peeling lower edge: a darker thin seam where bark curls away.
      ctx.fillStyle = darken(bandColor, 0.4);
      const seam = Math.max(1, bandHeight * 0.06);
      ctx.fillRect(0, y + bandHeight - seam, width, seam);
    }

    // 2) Vertical papery grain mottling via translucent noise streaks.
    if (grain > 0) {
      const grainColor = darken(fgColors[0], 0.5);
      const step = Math.max(2, Math.round(width / 160));
      for (let x = 0; x < width; x += step) {
        for (let y = 0; y < height; y += 4) {
          const n = noise(x * 0.04, y * 0.008);
          if (n > 0.4) {
            ctx.fillStyle = withAlpha(grainColor, (n - 0.4) * grain);
            ctx.fillRect(x, y, step, 4);
          }
        }
      }
    }

    // 3) Dark lenticel dashes — the birch signature — scattered along each band.
    const darkInk = darken(fgColors[fgColors.length - 1], 0.6);
    for (let b = 0; b < barkBands; b++) {
      const bandCenterY = b * bandHeight + bandHeight * 0.5;
      // Density × band width gives a candidate count; granularity already in barkBands.
      const candidates = Math.ceil(((width / bandHeight) * lenticelDensity) * 3);
      for (let i = 0; i < candidates; i++) {
        const px = rand() * width;
        const jitterY = (rand() - 0.5) * bandHeight * 0.5;
        const len = (rand() * 0.6 + 0.4) * lenticelLength * bandHeight;
        const thick = Math.max(1, bandHeight * (0.08 + rand() * 0.1));
        // Branch on the value (kept unconditional rand() above for stability).
        const py = bandCenterY + jitterY;
        ctx.fillStyle = withAlpha(darkInk, 0.65 + rand() * 0.35);
        ctx.beginPath();
        // Lenticels are elongated horizontal lens shapes (rounded ends).
        ctx.ellipse(px, py, len * 0.5, thick * 0.5, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};

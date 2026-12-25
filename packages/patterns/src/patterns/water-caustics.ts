import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'threshold',
    label: 'Caustic Threshold',
    type: 'slider',
    min: 0.3,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    key: 'octaves',
    label: 'Detail',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'bandWidth',
    label: 'Caustic Band Width',
    type: 'slider',
    min: 0.04,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.12,
  },
  colorOffsetParam(),
];

/**
 * Water Caustics — a rippling web of bright caustic lines, rendered by
 * sampling fbm noise on a coarse grid and brightening cells whose value sits
 * near a moving threshold band (the ridged caustic crest).
 */
// scheme-mode: semantic — bg + caustic web from fg pool
export const waterCaustics: PatternGenerator = {
  name: 'water-caustics',
  displayName: 'Water Caustics',
  description: 'The shimmering web of bright rippling light you see dancing on the bottom of a sunlit swimming pool',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const threshold = getParam(options, paramDefs, 'threshold');
    const octaves = Math.round(getParam(options, paramDefs, 'octaves'));
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const noise = createNoise2D(rand);
    // Offset so different seeds sample different noise regions.
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const crestColorIdx = Math.floor(rand() * fgColors.length);
    const crestColor = fgColors[(crestColorIdx + colorOffset) % fgColors.length];

    const baseNoiseScale = 0.012;
    const noiseScale = baseNoiseScale * granularity;
    const cx = width / 2;
    const cy = height / 2;
    const cellPx = Math.max(2, Math.round(4 / granularity));
    const cols = Math.ceil(width / cellPx) + 4;
    const rows = Math.ceil(height / cellPx) + 4;

    const bright = lighten(crestColor, 0.4);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c * cellPx;
        const y = r * cellPx;
        if (x > width || y > height) continue;
        // Ridged value: distance of fbm from the threshold band -> crest.
        // Anchor granularity about the canvas center (identity at granularity=1).
        const v =
          (fbm(
            noise,
            (x - cx + ox) * noiseScale + cx * baseNoiseScale,
            (y - cy + oy) * noiseScale + cy * baseNoiseScale,
            octaves,
          ) +
            1) /
          2;
        const d = Math.abs(v - threshold);
        if (d > bandWidth) continue;
        const intensity = 1 - d / bandWidth;
        ctx.fillStyle = withAlpha(intensity > 0.6 ? bright : crestColor, intensity);
        ctx.fillRect(x, y, cellPx, cellPx);
      }
    }
  },
};

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'radius',
    label: 'Disc Radius',
    type: 'slider',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
];

/**
 * Hexagonal close-packing of equal discs. Places discs in the densest
 * hexagonal arrangement where every circle touches six neighbors. Colors
 * are cycled from the fg palette.
 */
// scheme-mode: semantic
export const hexDiscPack: PatternGenerator = {
  name: 'hex-disc-pack',
  displayName: 'Hexagonal Disc Pack',
  description: 'Equal discs nestled in the densest hexagonal arrangement, every circle hugging six identical neighbours so the gaps shrink to tidy curved triangles.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseRadius = getParam(options, paramDefs, 'radius');
    const r = Math.max(2, baseRadius / granularity);

    // Consume rand unconditionally for color offset
    const colorOffset = Math.floor(rand() * fgColors.length);

    // Hex packing: diameter = 2r, row spacing = sqrt(3)*r
    const diameter = 2 * r;
    const rowSpacing = Math.sqrt(3) * r;

    const cols = Math.ceil(width / diameter) + 3;
    const rows = Math.ceil(height / rowSpacing) + 3;

    let colorIdx = colorOffset;

    for (let row = -2; row < rows; row++) {
      const isOdd = row % 2 !== 0;
      const xOffset = isOdd ? r : 0;
      const cy = row * rowSpacing;

      for (let col = -2; col < cols; col++) {
        const cx = col * diameter + xOffset;

        if (cx + r < 0 || cx - r > width || cy + r < 0 || cy - r > height) {
          colorIdx = (colorIdx + 1) % fgColors.length;
          continue;
        }

        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = fgColors[colorIdx % fgColors.length];
        ctx.fill();

        colorIdx = (colorIdx + 1) % fgColors.length;
      }
    }
  },
};

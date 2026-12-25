import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Number of fletching barbs (chevrons) stacked per feather segment.
    key: 'barbDensity',
    label: 'Barb Density',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    // Chevron slant strength (how far the feather barb points up the column).
    key: 'slant',
    label: 'Feather Slant',
    type: 'slider',
    min: 0.3,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.7,
    advanced: true,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Yagasuri / yabane (arrow feather) — vertical columns of arrow-fletching
 * chevrons. Each column stacks barb chevrons; alternate columns mirror their
 * slant direction so the feathers read as opposing arrow rows. Filled chevrons.
 */
// scheme-mode: semantic — bg fill + arrow-feather chevrons cycled from fg pool
export const yagasuri: PatternGenerator = {
  name: 'yagasuri',
  displayName: 'Yagasuri',
  description: 'Arrow-feather fletching chevrons stacked in mirrored vertical columns',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const barbDensity = Math.max(2, Math.round(getParam(options, paramDefs, 'barbDensity')));
    const slant = getParam(options, paramDefs, 'slant');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const colW = (Math.max(width, height) / 8) / granularity;
    // More barbs per column => shorter barb height (denser fletching).
    const barbH = (colW * 4) / barbDensity;

    const cols = Math.ceil(width / colW) + 4;
    const rows = Math.ceil(height / barbH) + 4;

    // Anchor both axes about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, colW);
    const { oy } = centeredGridOrigin(width, height, barbH);

    let idx = 0;
    for (let col = -2; col < cols; col++) {
      const x0 = col * colW + ox;
      const x1 = x0 + colW;
      // Mirror slant per alternate column for the arrow-row read.
      const up = col % 2 === 0 ? 1 : -1;

      for (let row = -2; row < rows; row++) {
        const y0 = row * barbH + oy;

        // Skip offscreen.
        if (x1 < 0 || x0 > width || y0 + barbH < 0 || y0 > height) {
          idx++;
          continue;
        }

        // A single fletching barb: a chevron pointing up (or down when mirrored)
        // built from two angled strokes filled as a band.
        const tip = up > 0 ? y0 : y0 + barbH;
        const baseY = up > 0 ? y0 + barbH : y0;
        const peak = baseY + (tip - baseY) * slant;

        ctx.fillStyle = fgColors[wrapIndex(idx + colorOffset, fgColors.length)];
        ctx.beginPath();
        ctx.moveTo(x0, baseY);
        ctx.lineTo((x0 + x1) / 2, peak);
        ctx.lineTo(x1, baseY);
        ctx.lineTo(x1, baseY + (tip - baseY) * (slant * 0.5));
        ctx.lineTo((x0 + x1) / 2, peak + (tip - peak) * 0.5);
        ctx.lineTo(x0, baseY + (tip - baseY) * (slant * 0.5));
        ctx.closePath();
        ctx.fill();

        idx++;
      }
    }
  },
};

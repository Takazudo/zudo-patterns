import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'bandCount',
    label: 'Band Count',
    type: 'slider',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    // Number of concentric V outlines nested within each band.
    key: 'nestCount',
    label: 'Nest Count',
    type: 'slider',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    // Horizontal repeats of the V apex across the canvas width (hardcoded-const 2).
    key: 'apexCount',
    label: 'Apex Count',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 2,
    advanced: true,
  },
  {
    // Stroke thickness as a fraction of the gap between nested rings (hardcoded-const 0.4).
    key: 'strokeRatio',
    label: 'Stroke Ratio',
    type: 'slider',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
    advanced: true,
  },
];

/**
 * Nested chevron — concentric V (arrowhead) outlines stacked inside each band.
 *
 * Each band hosts a family of co-apex V strokes that step outward like the
 * rings of an arrowhead target. Unlike `chevron` (filled gradient bands) and
 * `zigzag-bands` (single flat V boundary), the visual signature here is the
 * repeated parallel V contours nested within one row.
 */
// scheme-mode: semantic
export const nestedChevron: PatternGenerator = {
  name: 'nested-chevron',
  displayName: 'Nested Chevron',
  description: 'Concentric V arrowhead outlines stacked inside each row like nested rings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = getParam(options, paramDefs, 'bandCount');
    const nestCount = Math.max(2, Math.round(getParam(options, paramDefs, 'nestCount')));
    const apexCount = Math.max(1, Math.round(getParam(options, paramDefs, 'apexCount')));
    const strokeRatio = getParam(options, paramDefs, 'strokeRatio');

    const bandHeight = (Math.max(width, height) / bandCount) / granularity;
    const segW = width / apexCount;
    // Gap between adjacent nested V rings, and the apex rise of a single V.
    const ringGap = bandHeight / nestCount;
    const lineWidth = Math.max(1, ringGap * strokeRatio);
    // Vertical rise of the V from its base corners up to its apex.
    const apexRise = bandHeight * 0.75;

    // Rotate the starting color per band so adjacent rows differ.
    const colorStart = Math.floor(rand() * fgColors.length);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;

    // Anchor the band phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, bandHeight);
    const totalRows = Math.ceil(height / bandHeight) + 4;

    for (let row = -2; row < totalRows; row++) {
      const bandTop = row * bandHeight + oy;
      ctx.strokeStyle = fgColors[wrapIndex(row + colorStart, fgColors.length)];

      // Draw nestCount concentric V outlines, each offset further down the band.
      for (let n = 0; n < nestCount; n++) {
        const off = n * ringGap;
        const apexY = bandTop + off;
        const baseY = apexY + apexRise;

        ctx.beginPath();
        // A continuous zigzag of V apexes across the width forms the chevron ring.
        ctx.moveTo(-segW, baseY);
        for (let a = -1; a < apexCount + 1; a++) {
          ctx.lineTo((a + 0.5) * segW, apexY);
          ctx.lineTo((a + 1) * segW, baseY);
        }
        ctx.stroke();
      }
    }
  },
};

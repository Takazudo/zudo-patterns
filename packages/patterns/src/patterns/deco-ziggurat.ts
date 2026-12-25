import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'stepCount',
    label: 'Step Count',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  colorOffsetParam(),
];

const BASE_TILE = 90;

/**
 * deco-ziggurat — stepped ziggurat/pyramid silhouettes in rows.
 * Each tile holds a symmetric stepped pyramid built of stacked rectangles that
 * shrink toward the apex, tiled in rows for an Art-Deco terraced skyline feel.
 */
// scheme-mode: semantic — bg from palette[0]; ziggurat step bands from fg pool
export const decoZiggurat: PatternGenerator = {
  name: 'deco-ziggurat',
  displayName: 'Deco Ziggurat',
  description: 'Rows of stepped Art-Deco ziggurat pyramid silhouettes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(20, BASE_TILE * granularity);
    const stepCount = Math.max(2, Math.round(getParam(options, paramDefs, 'stepCount')));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const baseShift = Math.floor(rand() * fgColors.length);

    const stepH = tile / stepCount;
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    // Anchor grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const baseX = col * tile + ox;
        const baseY = row * tile + oy + tile; // bottom of the pyramid
        if (baseX > width || baseX + tile < 0) continue;
        for (let s = 0; s < stepCount; s++) {
          // Each step narrows toward the apex.
          const shrink = (s / stepCount) * (tile * 0.45);
          const x0 = baseX + shrink;
          const w = tile - shrink * 2;
          const y0 = baseY - (s + 1) * stepH;
          const ci = wrapIndex(s + colorOffset + baseShift + col, fgColors.length);
          ctx.fillStyle = fgColors[ci];
          ctx.fillRect(x0, y0, w, stepH + 0.5);
        }
      }
    }
  },
};

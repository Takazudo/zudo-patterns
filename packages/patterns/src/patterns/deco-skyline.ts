import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'tierCount',
    label: 'Setback Tiers',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  colorOffsetParam(),
];

const BASE_TILE = 80;

/**
 * deco-skyline — repeating Deco skyscraper skyline silhouettes.
 * Each tile is a setback skyscraper: a stack of centered rectangles narrowing
 * upward with a thin spire, repeated in rows for a Manhattan-Deco skyline.
 */
// scheme-mode: semantic — bg from palette[0]; tower tiers from fg pool
export const decoSkyline: PatternGenerator = {
  name: 'deco-skyline',
  displayName: 'Deco Skyline',
  description: 'Repeating Art-Deco setback skyscraper skyline silhouettes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(20, BASE_TILE * granularity);
    const tierCount = Math.max(2, Math.round(getParam(options, paramDefs, 'tierCount')));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const baseShift = Math.floor(rand() * fgColors.length);

    const tierH = tile / (tierCount + 1);
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    // Anchor grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    for (let row = -2; row < rows; row++) {
      const baseY = row * tile + oy + tile;
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + ox + tile / 2;
        if (cx + tile < 0 || cx - tile > width) continue;
        // Stacked setback tiers narrowing toward the top.
        for (let t = 0; t < tierCount; t++) {
          const w = tile * (1 - (t / tierCount) * 0.7);
          const y0 = baseY - (t + 1) * tierH;
          const ci = wrapIndex(t + colorOffset + baseShift + col, fgColors.length);
          ctx.fillStyle = fgColors[ci];
          ctx.fillRect(cx - w / 2, y0, w, tierH + 0.5);
        }
        // Thin spire on top.
        const spireH = tierH * 0.9;
        const spireW = Math.max(1, tile * 0.06);
        const spireCi = wrapIndex(tierCount + colorOffset + baseShift, fgColors.length);
        ctx.fillStyle = fgColors[spireCi];
        ctx.fillRect(cx - spireW / 2, baseY - tierCount * tierH - spireH, spireW, spireH);
      }
    }
  },
};

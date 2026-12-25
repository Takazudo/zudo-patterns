import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'archCount',
    label: 'Arch Count',
    type: 'slider',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  colorOffsetParam(),
];

const BASE_TILE = 90;

/**
 * deco-stepped-arch — concentric stepped horseshoe arches.
 * Each tile nests several horseshoe arches (vertical legs + semicircle top)
 * that step inward, drawn outer→inner as cycling colour bands.
 */
// scheme-mode: semantic — bg from palette[0]; nested arch bands from fg pool
export const decoSteppedArch: PatternGenerator = {
  name: 'deco-stepped-arch',
  displayName: 'Deco Stepped Arch',
  description: 'Concentric stepped horseshoe arches in cycling palette bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(20, BASE_TILE * granularity);
    const archCount = Math.max(2, Math.round(getParam(options, paramDefs, 'archCount')));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const baseShift = Math.floor(rand() * fgColors.length);

    const halfW = tile / 2;
    const bandW = halfW / archCount;
    ctx.lineCap = 'butt';

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    for (let row = -2; row < rows; row++) {
      const cy = row * tile + tile * 0.85 + oy; // springline near tile bottom
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + halfW + ox;
        if (cx + halfW < 0 || cx - halfW > width) continue;
        for (let a = 0; a < archCount; a++) {
          const r = halfW - (a + 0.5) * bandW;
          if (r <= 0) break;
          const legBottom = cy + tile * 0.55;
          const ci = wrapIndex(a + colorOffset + baseShift + col, fgColors.length);
          ctx.strokeStyle = fgColors[ci];
          ctx.lineWidth = bandW + 0.5;
          ctx.beginPath();
          ctx.moveTo(cx - r, legBottom);
          ctx.lineTo(cx - r, cy);
          ctx.arc(cx, cy, r, Math.PI, 2 * Math.PI);
          ctx.lineTo(cx + r, legBottom);
          ctx.stroke();
        }
      }
    }
  },
};

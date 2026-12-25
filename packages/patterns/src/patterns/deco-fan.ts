import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'ribCount',
    label: 'Rib Count',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  colorOffsetParam(),
];

const BASE_TILE = 80;

/**
 * deco-fan — overlapping Art-Deco fan/shell scallops in rows.
 * Each scallop is an upper semicircle filled with concentric rib bands, and
 * rows overlap by half a tile so the fans interlock like a scalloped roof.
 */
// scheme-mode: semantic — bg from palette[0]; fan rib bands from fg pool
export const decoFan: PatternGenerator = {
  name: 'deco-fan',
  displayName: 'Deco Fan',
  description: 'Overlapping Art-Deco fan scallops with concentric ribs in rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(16, BASE_TILE * granularity);
    const radius = tile / 2;
    const ribCount = Math.max(2, Math.round(getParam(options, paramDefs, 'ribCount')));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const ribWidth = radius / ribCount;

    // Consume one rand() unconditionally for stable PRNG advance.
    const baseShift = Math.floor(rand() * fgColors.length);

    ctx.lineCap = 'butt';

    const rowStep = tile / 2; // overlapping rows
    const rows = Math.ceil(height / rowStep) + 4;
    const cols = Math.ceil(width / tile) + 4;
    // Center the base grid origin; row offset and xOffset are relative to this.
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep + tile + oy;
      const xOffset = row % 2 === 0 ? 0 : radius;
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + radius + xOffset + ox;
        if (cx + radius < 0 || cx - radius > width) continue;
        for (let r = 0; r < ribCount; r++) {
          const rad = radius - (r + 0.5) * ribWidth;
          if (rad <= 0) break;
          const ci = wrapIndex(r + colorOffset + baseShift + row, fgColors.length);
          ctx.strokeStyle = fgColors[ci];
          ctx.lineWidth = ribWidth + 0.5;
          ctx.beginPath();
          ctx.arc(cx, cy, rad, Math.PI, 2 * Math.PI);
          ctx.stroke();
        }
      }
    }
  },
};

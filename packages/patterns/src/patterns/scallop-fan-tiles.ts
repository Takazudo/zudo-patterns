import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of fan tiles across the canvas at granularity 1.
  { type: 'slider', key: 'tileCount', label: 'Tile Count', min: 4, max: 14, step: 1, defaultValue: 7 },
  // Number of wedge segments in each fan.
  { type: 'slider', key: 'wedges', label: 'Wedges', min: 3, max: 9, step: 1, defaultValue: 5 },
  // Granularity scales the fan size (tiling).
  granularityParam({ label: 'Fan Size' }),
];

/**
 * Scallop Fan Tiles — a grid of quarter/half fans each split into colored wedge
 * segments, an Art-Deco scallop-fan tessellation.
 */
// scheme-mode: semantic — bg + per-wedge fg colors
export const scallopFanTiles: PatternGenerator = {
  name: 'scallop-fan-tiles',
  displayName: 'Scallop Fan Tiles',
  description: 'A grid of half-fans split into colored wedge segments',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const tileCount = Math.round(getParam(options, paramDefs, 'tileCount'));
    const wedges = Math.round(getParam(options, paramDefs, 'wedges'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / tileCount) * granularity;
    const radius = cell;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const fx = col * cell + ox + cell * 0.5;
        const fy = row * cell + oy + cell;
        if (fx < -cell || fx > width + cell || fy < -cell || fy > height + cell) continue;
        for (let w = 0; w < wedges; w++) {
          const a0 = Math.PI + (Math.PI * w) / wedges;
          const a1 = Math.PI + (Math.PI * (w + 1)) / wedges;
          const ci = (row + col + w + pick) % fgColors.length;
          ctx.fillStyle = fgColors[((ci % fgColors.length) + fgColors.length) % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(fx, fy);
          ctx.arc(fx, fy, radius, a0, a1);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};

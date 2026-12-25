import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'ribCount',
    label: 'Rib Count',
    type: 'slider',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  colorOffsetParam(),
];

const BASE_TILE = 90;

/**
 * deco-shell — Deco clamshell with radiating ribs grid.
 * Each tile draws a fan-shaped clamshell: an outer semicircle outline filled by
 * thin ribs that radiate from the hinge point, tiled across a grid.
 */
// scheme-mode: semantic — bg from palette[0]; shell ribs from fg pool
export const decoShell: PatternGenerator = {
  name: 'deco-shell',
  displayName: 'Deco Shell',
  description: 'Grid of Art-Deco clamshells with radiating ribs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(20, BASE_TILE * granularity);
    const radius = tile / 2;
    const ribCount = Math.max(3, Math.round(getParam(options, paramDefs, 'ribCount')));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const baseShift = Math.floor(rand() * fgColors.length);

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    for (let row = -2; row < rows; row++) {
      // Hinge sits at the top of the tile; shell opens downward.
      const hingeY = row * tile + tile * 0.1 + oy;
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + radius + ox;
        if (cx + radius < 0 || cx - radius > width) continue;
        // Fill the shell body first.
        const bodyCi = wrapIndex(colorOffset + baseShift + row + col, fgColors.length);
        ctx.fillStyle = fgColors[bodyCi];
        ctx.beginPath();
        ctx.arc(cx, hingeY, radius, 0, Math.PI);
        ctx.closePath();
        ctx.fill();
        // Radiating ribs from the hinge.
        ctx.lineWidth = Math.max(1, radius * 0.04);
        for (let r = 0; r <= ribCount; r++) {
          const a = (r / ribCount) * Math.PI;
          const ci = wrapIndex(r + colorOffset + baseShift + 1, fgColors.length);
          ctx.strokeStyle = fgColors[ci];
          ctx.beginPath();
          ctx.moveTo(cx, hingeY);
          ctx.lineTo(cx + Math.cos(a) * radius, hingeY + Math.sin(a) * radius);
          ctx.stroke();
        }
      }
    }
  },
};

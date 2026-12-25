import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'pocketDepth',
    label: 'Pocket Depth',
    min: 0.3,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.55,
  },
];

/**
 * Waffle Weave Cells — honeycomb waffle weave of recessed square pockets.
 * Long floats sink each cell into a textured grid of little wells with raised ridges.
 */
// scheme-mode: minimal-2
export const waffleWeave: PatternGenerator = {
  name: 'waffle-weave',
  displayName: 'Waffle Weave Cells',
  description: 'A honeycomb waffle weave of recessed square pockets framed by raised ridges, the long floats sinking each cell into a textured grid of little wells.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pocketDepth = getParam(options, paramDefs, 'pocketDepth');

    const cellSize = Math.max(6, Math.round((Math.min(width, height) / 12) / granularity));

    const fg = fgColors[0];
    const fgRidge = lighten(fg, 0.25);   // raised ridge color (bright)
    const fgWell = darken(fg, 0.85);     // recessed well color (dark)
    const fgMid = fg;                     // transition
    const ridgeW = Math.max(2, Math.round(cellSize * (1 - pocketDepth)));

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cellSize + ox;
        const y = row * cellSize + oy;

        if (x > width + cellSize || y > height + cellSize) continue;

        // Draw cell as nested squares: outer ridge then inner well
        // Outer (raised ridge frame)
        ctx.fillStyle = fgRidge;
        ctx.fillRect(x, y, cellSize, cellSize);

        // Inner recessed pocket
        const innerX = x + ridgeW;
        const innerY = y + ridgeW;
        const innerSize = cellSize - ridgeW * 2;

        if (innerSize > 0) {
          // Multi-level depth: gradient of concentric squares
          const levels = Math.max(1, Math.floor(innerSize / 2));
          for (let lv = 0; lv < levels; lv++) {
            const t = lv / Math.max(1, levels - 1);
            // Interpolate from fgMid at edges to fgWell at center
            const r1 = parseInt(fgMid.slice(1, 3), 16);
            const g1 = parseInt(fgMid.slice(3, 5), 16);
            const b1 = parseInt(fgMid.slice(5, 7), 16);
            const r2 = parseInt(fgWell.slice(1, 3), 16);
            const g2 = parseInt(fgWell.slice(3, 5), 16);
            const b2 = parseInt(fgWell.slice(5, 7), 16);
            const r = Math.round(r1 + (r2 - r1) * t);
            const g = Math.round(g1 + (g2 - g1) * t);
            const b = Math.round(b1 + (b2 - b1) * t);
            ctx.fillStyle = `rgb(${r},${g},${b})`;
            ctx.fillRect(
              innerX + lv,
              innerY + lv,
              Math.max(1, innerSize - lv * 2),
              Math.max(1, innerSize - lv * 2),
            );
          }

          // Deepest well center
          ctx.fillStyle = fgWell;
          const center = Math.floor(levels / 2);
          if (innerSize - center * 2 > 0) {
            ctx.fillRect(
              innerX + center,
              innerY + center,
              innerSize - center * 2,
              innerSize - center * 2,
            );
          }
        }

        // Top-left highlight on ridge (light catches raised edge)
        ctx.strokeStyle = lighten(fg, 0.35);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y + cellSize);
        ctx.lineTo(x, y);
        ctx.lineTo(x + cellSize, y);
        ctx.stroke();

        // Bottom-right shadow on ridge
        ctx.strokeStyle = darken(fg, 0.7);
        ctx.beginPath();
        ctx.moveTo(x + cellSize, y);
        ctx.lineTo(x + cellSize, y + cellSize);
        ctx.lineTo(x, y + cellSize);
        ctx.stroke();
      }
    }
  },
};

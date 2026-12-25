import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'iconScale',
    label: 'Heart Size',
    min: 0.5,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.78,
  },
  granularityParam(),
];

/**
 * Heart icon grid — filled heart glyphs stacked on a half-staggered grid.
 * Each heart is two top lobes (circles) plus a bottom triangle point.
 * Odd rows shift half a cell to break the rigid grid into a stacked field.
 */
// scheme-mode: semantic — bg + heart fills from fg pool
export const heartIconGridStack: PatternGenerator = {
  name: 'heart-icon-grid-stack',
  displayName: 'Heart Icon Grid Stack',
  description: 'Half-staggered grid of filled heart icons stacked across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const iconScale = getParam(options, paramDefs, 'iconScale');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const size = cell * iconScale;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const stagger = (row & 1) === 0 ? 0 : cell / 2;
        const cx = col * cell + ox + cell / 2 + stagger;
        const cy = row * cell + oy + cell / 2;

        const colorIndex = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.fillStyle = fgColors[colorIndex % fgColors.length];

        const w = size * 0.5;
        const lobeR = w * 0.5;
        const topY = cy - w * 0.32;
        // two top lobes
        ctx.beginPath();
        ctx.arc(cx - lobeR * 0.55, topY, lobeR, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx + lobeR * 0.55, topY, lobeR, 0, Math.PI * 2);
        ctx.fill();
        // bottom point triangle
        ctx.beginPath();
        ctx.moveTo(cx - w, topY);
        ctx.lineTo(cx + w, topY);
        ctx.lineTo(cx, cy + size * 0.5);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

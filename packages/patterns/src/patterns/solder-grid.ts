import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 8, max: 36, step: 1, defaultValue: 18 },
  { type: 'slider', key: 'jumperDensity', label: 'Jumper Density', min: 0, max: 0.4, step: 0.02, defaultValue: 0.12 },
  { type: 'slider', key: 'padSize', label: 'Pad Size', min: 0.12, max: 0.35, step: 0.01, defaultValue: 0.22 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Solder grid — a perfboard texture: a regular grid of solder dots (ringed pads
 * with a drilled hole), with occasional straight jumper traces connecting an
 * adjacent dot horizontally or vertically. Jumper presence per node is a seeded
 * draw. Granularity sizes the grid cell.
 */
// scheme-mode: semantic — bg as board; solder dots + jumpers from fg pool
export const solderGrid: PatternGenerator = {
  name: 'solder-grid',
  displayName: 'Solder Grid',
  description: 'Perfboard solder-dot grid with occasional jumper traces',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.max(4, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const jumperDensity = getParam(options, paramDefs, 'jumperDensity');
    const padSize = getParam(options, paramDefs, 'padSize');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.min(width, height) / divisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const solder = fgColors[colorOffset % fgColors.length];
    const jumper = fgColors[(colorOffset + 1) % fgColors.length];
    const padR = Math.max(1.2, cell * padSize);
    const jumperW = Math.max(0.8, cell * 0.1);

    ctx.lineCap = 'round';

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Pass 1: jumpers (under the dots).
    ctx.strokeStyle = jumper;
    ctx.lineWidth = jumperW;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = (col + 0.5) * cell + ox;
        const y = (row + 0.5) * cell + oy;
        const onCanvas = x >= -cell && x <= width + cell && y >= -cell && y <= height + cell;
        const jRight = rand() < jumperDensity;
        const jDown = rand() < jumperDensity;
        if (!onCanvas) continue;
        if (jRight) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + cell, y);
          ctx.stroke();
        }
        if (jDown) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + cell);
          ctx.stroke();
        }
      }
    }

    // Pass 2: solder dots (ringed pad + drilled hole).
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = (col + 0.5) * cell + ox;
        const y = (row + 0.5) * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        ctx.fillStyle = lighten(solder, 0.1);
        ctx.beginPath();
        ctx.arc(x, y, padR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = darken(bg, 0.12);
        ctx.beginPath();
        ctx.arc(x, y, padR * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};

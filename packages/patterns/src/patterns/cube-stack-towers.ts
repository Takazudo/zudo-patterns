import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 6, max: 26, step: 1, defaultValue: 13 },
  { type: 'slider', key: 'maxFloors', label: 'Max Floors', min: 2, max: 9, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'faceDarkness', label: 'Side Darkness', min: 0.15, max: 0.7, step: 0.05, defaultValue: 0.45 },
  { type: 'slider', key: 'roofBrightness', label: 'Roof Brightness', min: 0, max: 0.5, step: 0.05, defaultValue: 0.3 },
  colorOffsetParam(),
];

/**
 * Cube stack towers — a flat-2.5D city of square footprints, each extruded
 * upward by a random floor count to read as a building. Towers are drawn
 * back-to-front (far rows first) so nearer towers occlude the ones behind.
 * Each tower draws front + side + roof faces with shaded fg color.
 */
// scheme-mode: semantic — bg + extruded face shades from fg pool
export const cubeStackTowers: PatternGenerator = {
  name: 'cube-stack-towers',
  displayName: 'Cube Stack Towers',
  description: 'Extruded square footprints forming a stacked tower city',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const maxFloors = getParam(options, paramDefs, 'maxFloors');
    const faceDarkness = getParam(options, paramDefs, 'faceDarkness');
    const roofBrightness = getParam(options, paramDefs, 'roofBrightness');

    const cell = Math.max(width, height) / gridDivisions;
    const depth = cell * 0.45; // px per floor for the extrusion offset
    const sideW = cell * 0.4; // false-extrusion side width

    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const floors: number[][] = [];
    const colors: string[][] = [];
    for (let row = 0; row < rows + 4; row++) {
      const fl: number[] = [];
      const cl: string[] = [];
      for (let col = 0; col < cols + 4; col++) {
        fl.push(1 + Math.floor(rand() * maxFloors));
        cl.push(rotatedFg[Math.floor(rand() * rotatedFg.length)]);
      }
      floors.push(fl);
      colors.push(cl);
    }

    // Back-to-front: far rows (small row) first.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const tall = floors[(row + 2) % floors.length][(col + 2) % floors[0].length] * depth;

        if (x < -cell * 2 || x > width + cell * 2 || y < -cell - tall || y > height + cell * 2) continue;

        const color = colors[(row + 2) % colors.length][(col + 2) % colors[0].length];
        drawTower(ctx, x, y, cell, sideW, tall, color, faceDarkness, roofBrightness);
      }
    }
  },
};

function drawTower(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  cell: number,
  sideW: number,
  tall: number,
  color: string,
  faceDarkness: number,
  roofBrightness: number,
): void {
  const topY = y - tall;
  // Side (right) face — drawn first so the front overlaps its left edge.
  ctx.fillStyle = darken(color, faceDarkness);
  ctx.beginPath();
  ctx.moveTo(x + cell, topY);
  ctx.lineTo(x + cell + sideW, topY - sideW * 0.6);
  ctx.lineTo(x + cell + sideW, y + cell - sideW * 0.6);
  ctx.lineTo(x + cell, y + cell);
  ctx.closePath();
  ctx.fill();

  // Roof
  ctx.fillStyle = lighten(color, roofBrightness);
  ctx.beginPath();
  ctx.moveTo(x, topY);
  ctx.lineTo(x + cell, topY);
  ctx.lineTo(x + cell + sideW, topY - sideW * 0.6);
  ctx.lineTo(x + sideW, topY - sideW * 0.6);
  ctx.closePath();
  ctx.fill();

  // Front face
  ctx.fillStyle = color;
  ctx.fillRect(x, topY, cell, tall + cell);
}

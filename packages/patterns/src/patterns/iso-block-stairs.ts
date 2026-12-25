import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 5, max: 24, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'maxSteps', label: 'Max Stair Height', min: 1, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'topBrightness', label: 'Top Brightness', min: 0, max: 0.5, step: 0.05, defaultValue: 0.28 },
  { type: 'slider', key: 'rightDarkness', label: 'Right Darkness', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.6 },
  colorOffsetParam(),
];

/**
 * Isometric block stairs — a lattice of iso cubes each extruded to a random
 * integer stair height. Cubes are drawn back-to-front (rows ascending, then by
 * stacked level) so the painter's algorithm produces correct overlap of the
 * stepped towers. Offscreen columns are skipped before any face draws.
 */
// scheme-mode: semantic — bg + 3 iso face shades per fg color
export const isoBlockStairs: PatternGenerator = {
  name: 'iso-block-stairs',
  displayName: 'Iso Block Stairs',
  description: 'Isometric blocks extruded into stepped stair towers',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const maxSteps = getParam(options, paramDefs, 'maxSteps');
    const topBrightness = getParam(options, paramDefs, 'topBrightness');
    const rightDarkness = getParam(options, paramDefs, 'rightDarkness');

    const cubeSize = Math.max(width, height) / gridDivisions;
    const w = (cubeSize * Math.sqrt(3)) / 2;
    const h = cubeSize;
    const dx = w * 2;
    const dy = h;

    const { ox } = centeredGridOrigin(width, height, dx);
    const { oy } = centeredGridOrigin(width, height, dy);

    const cols = Math.ceil(width / dx) + 4;
    const rows = Math.ceil(height / dy) + 4;

    // Pre-roll per-cell color + height (unconditional rand draws for stability).
    const cell: { color: string; steps: number }[][] = [];
    for (let row = 0; row < rows + 4; row++) {
      const line: { color: string; steps: number }[] = [];
      for (let col = 0; col < cols + 4; col++) {
        const color = rotatedFg[Math.floor(rand() * rotatedFg.length)];
        const steps = 1 + Math.floor(rand() * maxSteps);
        line.push({ color, steps });
      }
      cell.push(line);
    }

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const isEvenRow = (row & 1) === 0;
        const baseX = col * dx + (isEvenRow ? 0 : w) + ox;
        const baseY = row * dy + oy;

        if (baseX < -dx * 2 || baseX > width + dx * 2 || baseY < -h * (maxSteps + 2) || baseY > height + h * 2) continue;

        const { color, steps } = cell[(row + 2) % cell.length][(col + 2) % cell[0].length];
        // Draw the column from the deepest level up so higher steps overlap lower.
        for (let level = 0; level < steps; level++) {
          const cy = baseY - level * (h * 0.5);
          drawIsoTopCube(ctx, baseX, cy, w, h, color, topBrightness, rightDarkness);
        }
      }
    }
  },
};

function drawIsoTopCube(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  color: string,
  topBrightness: number,
  rightDarkness: number,
): void {
  // Left face
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx - w, cy - h / 2);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx, cy + h);
  ctx.lineTo(cx - w, cy + h / 2);
  ctx.closePath();
  ctx.fill();

  // Right face (darkest)
  ctx.fillStyle = darken(color, rightDarkness);
  ctx.beginPath();
  ctx.moveTo(cx + w, cy - h / 2);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx, cy + h);
  ctx.lineTo(cx + w, cy + h / 2);
  ctx.closePath();
  ctx.fill();

  // Top face (lightest)
  ctx.fillStyle = lighten(color, topBrightness);
  ctx.beginPath();
  ctx.moveTo(cx, cy - h);
  ctx.lineTo(cx + w, cy - h / 2);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx - w, cy - h / 2);
  ctx.closePath();
  ctx.fill();
}

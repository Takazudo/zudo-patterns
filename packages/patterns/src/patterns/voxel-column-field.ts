import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 5, max: 24, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'noiseScale', label: 'Terrain Smoothness', min: 0.5, max: 4, step: 0.1, defaultValue: 1.6 },
  { type: 'slider', key: 'maxHeight', label: 'Max Column Height', min: 0.3, max: 2.5, step: 0.1, defaultValue: 1.4 },
  { type: 'slider', key: 'sideDarkness', label: 'Side Darkness', min: 0.2, max: 0.8, step: 0.05, defaultValue: 0.5 },
  colorOffsetParam(),
];

/**
 * Voxel column field — an isometric heightfield: each grid cell becomes a
 * square voxel column whose height is sampled from smooth 2D noise, evoking a
 * low-poly terrain of blocks. Columns are drawn back-to-front (far rows then
 * far cols) so the painter's algorithm hides occluded faces. Offscreen columns
 * are skipped. Color is sampled by height band from the fg pool.
 */
// scheme-mode: semantic — bg + voxel face shades from fg pool
export const voxelColumnField: PatternGenerator = {
  name: 'voxel-column-field',
  displayName: 'Voxel Column Field',
  description: 'Isometric noise heightfield of square voxel columns',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    const maxHeight = getParam(options, paramDefs, 'maxHeight');
    const sideDarkness = getParam(options, paramDefs, 'sideDarkness');

    const cubeSize = Math.max(width, height) / gridDivisions;
    const w = (cubeSize * Math.sqrt(3)) / 2;
    const h = cubeSize;
    const dx = w * 2;
    const dy = h;

    const { ox } = centeredGridOrigin(width, height, dx);
    const { oy } = centeredGridOrigin(width, height, dy);

    const cols = Math.ceil(width / dx) + 4;
    const rows = Math.ceil(height / dy) + 4;

    const inv = 1 / Math.max(cols, rows);
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const isEvenRow = (row & 1) === 0;
        const baseX = col * dx + (isEvenRow ? 0 : w) + ox;
        const baseY = row * dy + oy;

        if (baseX < -dx * 2 || baseX > width + dx * 2 || baseY < -h * 6 || baseY > height + h * 2) continue;

        const n = (noise(col * inv * noiseScale, row * inv * noiseScale) + 1) / 2;
        const tall = n * maxHeight * cubeSize;
        const ci = Math.min(rotatedFg.length - 1, Math.floor(n * rotatedFg.length));
        const color = rotatedFg[ci];
        drawVoxelColumn(ctx, baseX, baseY, w, h, tall, color, sideDarkness);
      }
    }
  },
};

function drawVoxelColumn(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  tall: number,
  color: string,
  sideDarkness: number,
): void {
  const topY = cy - tall;
  // Left face
  ctx.fillStyle = darken(color, sideDarkness * 0.5);
  ctx.beginPath();
  ctx.moveTo(cx - w, topY - h / 2);
  ctx.lineTo(cx, topY);
  ctx.lineTo(cx, cy + h);
  ctx.lineTo(cx - w, cy + h / 2);
  ctx.closePath();
  ctx.fill();

  // Right face (darkest)
  ctx.fillStyle = darken(color, sideDarkness);
  ctx.beginPath();
  ctx.moveTo(cx + w, topY - h / 2);
  ctx.lineTo(cx, topY);
  ctx.lineTo(cx, cy + h);
  ctx.lineTo(cx + w, cy + h / 2);
  ctx.closePath();
  ctx.fill();

  // Top face (lightest)
  ctx.fillStyle = lighten(color, 0.2);
  ctx.beginPath();
  ctx.moveTo(cx, topY - h);
  ctx.lineTo(cx + w, topY - h / 2);
  ctx.lineTo(cx, topY);
  ctx.lineTo(cx - w, topY - h / 2);
  ctx.closePath();
  ctx.fill();
}

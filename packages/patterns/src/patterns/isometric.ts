import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Pattern Granularity Refactor (pgen#2099): relabelled as granularity control (A-type).
  // Table pgen#2095 named this "cubeSize" after the derived quantity, but the actual
  // backing slider is gridDivisions (code: cubeSize = max/gridDivisions/zoom). Key
  // kept as gridDivisions to avoid orphaning saved compositions. Cited voxel-iso-blocks
  // row (same code shape) as precedent.
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 6, max: 30, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'topBrightness', label: 'Top Brightness', min: 0, max: 0.5, step: 0.05, defaultValue: 0.3 },
  { type: 'slider', key: 'rightDarkness', label: 'Right Darkness', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.65 },
  {
    // Palette rotation offset for color clustering, drawn once per seed (isometric.ts:37).
    // Exposes as a colorOffset select with seedRandomize:true so it participates
    // in seed-based diversification while allowing manual override.
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: [
      { value: 0, label: '0' },
      { value: 1, label: '1' },
      { value: 2, label: '2' },
      { value: 3, label: '3' },
      { value: 4, label: '4' },
      { value: 5, label: '5' },
      { value: 6, label: '6' },
    ],
    defaultValue: 0,
    advanced: true,
  },
  {
    // Cube edge outline darkness factor. Hardcoded at darken(color, 0.4) (isometric.ts:132).
    key: 'edgeDarken',
    label: 'Edge Line Darkness',
    type: 'slider',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
    advanced: true,
  },
];

/**
 * Isometric cube grid — Each cube shows 3 faces (top, left, right) with
 * different brightness of the same color. Creates an Escher-like 3D
 * impossible geometry illusion.
 */
// scheme-mode: semantic — bg + 3D cube face colors from fg pool
export const isometric: PatternGenerator = {
  name: 'isometric',
  displayName: 'Isometric',
  description: 'Isometric cube grid with 3D impossible geometry illusion',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Palette rotation offset for color clustering — seed-randomized via select param.
    // Formerly a raw rand() draw (isometric.ts:37); now replaced by the colorOffset
    // seedRandomize:true select which issues its own draw in randomizeDefaults.
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    // Rotate fg colors by seed-based offset
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    // Cube dimensions
    // Pattern Granularity Refactor (pgen#2099): gridDivisions slider is now the
    // granularity control (A-type). The former / zoom is dropped; at default
    // gridDivisions=14 output is byte-identical to old zoom=1.
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const cubeSize = Math.max(width, height) / gridDivisions;

    // Isometric grid spacing
    const dx = cubeSize * Math.sqrt(3);
    const dy = cubeSize * 1.5;

    // Anchor the iso lattice about the canvas CENTER — see pattern-spec §"Granularity
    // Root Point". X-pitch (dx) ≠ Y-pitch (dy) → per-axis call. The per-row half-step
    // X interlace offset is preserved on top of the centered origin (never doubled),
    // and the back-to-front draw order (row ascending) is untouched.
    const { ox } = centeredGridOrigin(width, height, dx);
    const { oy } = centeredGridOrigin(width, height, dy);

    const cols = Math.ceil(width / dx) + 4;
    const rows = Math.ceil(height / dy) + 4;

    // Pre-assign colors to positions
    const cubeColors: string[][] = [];
    for (let row = 0; row < rows + 4; row++) {
      const rowColors: string[] = [];
      for (let col = 0; col < cols + 4; col++) {
        rowColors.push(rotatedFg[Math.floor(rand() * rotatedFg.length)]);
      }
      cubeColors.push(rowColors);
    }

    const topBrightness = getParam(options, paramDefs, 'topBrightness');
    const rightDarkness = getParam(options, paramDefs, 'rightDarkness');
    const edgeDarken = getParam(options, paramDefs, 'edgeDarken');

    // Draw cubes back to front (top to bottom)
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const isEvenRow = (row & 1) === 0;
        const cx = col * dx + (isEvenRow ? 0 : dx / 2) + ox;
        const cy = row * dy + oy;

        // Skip offscreen cubes
        if (cx < -cubeSize * 2 || cx > width + cubeSize * 2 ||
            cy < -cubeSize * 2 || cy > height + cubeSize * 2) continue;

        const baseColor = cubeColors[(row + 2) % cubeColors.length][(col + 2) % cubeColors[0].length];

        drawIsoCube(ctx, cx, cy, cubeSize, baseColor, topBrightness, rightDarkness, edgeDarken);
      }
    }
  },
};

function drawIsoCube(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  color: string,
  topBrightness: number,
  rightDarkness: number,
  edgeDarken: number,
): void {
  const h = size;
  const w = size * Math.sqrt(3) / 2;

  // Top face (lightest)
  const topColor = lighten(color, topBrightness);
  ctx.fillStyle = topColor;
  ctx.beginPath();
  ctx.moveTo(cx, cy - h);
  ctx.lineTo(cx + w, cy - h / 2);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx - w, cy - h / 2);
  ctx.closePath();
  ctx.fill();

  // Left face (medium)
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx - w, cy - h / 2);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx, cy + h);
  ctx.lineTo(cx - w, cy + h / 2);
  ctx.closePath();
  ctx.fill();

  // Right face (darkest)
  const rightColor = darken(color, rightDarkness);
  ctx.fillStyle = rightColor;
  ctx.beginPath();
  ctx.moveTo(cx + w, cy - h / 2);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx, cy + h);
  ctx.lineTo(cx + w, cy + h / 2);
  ctx.closePath();
  ctx.fill();

  // Edge lines for definition
  ctx.strokeStyle = darken(color, edgeDarken);
  ctx.lineWidth = 0.5;

  // Top face outline
  ctx.beginPath();
  ctx.moveTo(cx, cy - h);
  ctx.lineTo(cx + w, cy - h / 2);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx - w, cy - h / 2);
  ctx.closePath();
  ctx.stroke();

  // Left face outline
  ctx.beginPath();
  ctx.moveTo(cx - w, cy - h / 2);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx, cy + h);
  ctx.lineTo(cx - w, cy + h / 2);
  ctx.closePath();
  ctx.stroke();

  // Right face outline
  ctx.beginPath();
  ctx.moveTo(cx + w, cy - h / 2);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx, cy + h);
  ctx.lineTo(cx + w, cy + h / 2);
  ctx.closePath();
  ctx.stroke();
}

import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 5, max: 22, step: 1, defaultValue: 11 },
  // maxHeight: bounds the per-cell seeded stack height (hr = 1 + floor(rand()*maxStack)),
  // so each integer re-rolls the whole voxel terrain silhouette and shifts the
  // iso origin/row span. Structural despite the dimension-style key. (pgen#2189)
  { type: 'slider', key: 'maxHeight', label: 'Max Stack Height', min: 1, max: 6, step: 1, defaultValue: 3, modulationProfile: 'structural' },
  { type: 'slider', key: 'topBrightness', label: 'Top Brightness', min: 0, max: 0.5, step: 0.05, defaultValue: 0.28 },
  // sideDarkness: right-face darkness (formerly hardcoded darken(color, 0.45)). (pgen#2462)
  { type: 'slider', key: 'sideDarkness', label: 'Side Darkness', min: 0, max: 0.8, step: 0.05, defaultValue: 0.45, advanced: true },
  // blockHeightRatio: multiplier for cube unit height relative to tile width (formerly hardcoded 1.0). (pgen#2462)
  { type: 'slider', key: 'blockHeightRatio', label: 'Block Height Ratio', min: 0.3, max: 2, step: 0.1, defaultValue: 1.0, advanced: true },
];

/**
 * Voxel iso blocks — a grid of isometric cube STACKS. Each cell gets a
 * seeded integer height; the column is iso-projected and drawn back-to-front
 * as one tall extruded prism (top rhombus + left + right faces shaded as
 * three brightnesses of one palette color). Distinct from `isometric`, which
 * tiles single unit cubes at a flat constant height; here per-cell height
 * variation produces a chunky voxel-terrain silhouette.
 */
// scheme-mode: semantic — bg + per-stack cube color (3 face shades) from fg pool
export const voxelIsoBlocks: PatternGenerator = {
  name: 'voxel-iso-blocks',
  displayName: 'Voxel Iso Blocks',
  description: 'A 3D-looking field of stacked cubes at varying heights, each shaded on three faces for depth, like an isometric block city',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const maxStack = Math.max(1, Math.round(getParam(options, paramDefs, 'maxHeight')));
    const topBrightness = getParam(options, paramDefs, 'topBrightness');

    const sideDarkness = getParam(options, paramDefs, 'sideDarkness');
    const blockHeightRatio = getParam(options, paramDefs, 'blockHeightRatio');

    // Tile half-width / half-height for a 2:1 isometric projection.
    // gridDivisions is the granularity control (pgen#2114): more divisions = smaller blocks.
    const tw = Math.max(width, height) / gridDivisions;
    const halfW = tw;
    const halfH = tw / 2;
    // blockHeightRatio multiplies the unit cube height (formerly hardcoded to tw). (pgen#2462)
    const cubeH = tw * blockHeightRatio; // vertical rise of one voxel unit

    // Grid large enough to fill the canvas after iso projection.
    const cols = Math.ceil(width / halfW) + gridDivisions + 4;
    const rows = Math.ceil((height + maxStack * cubeH) / halfH) + gridDivisions + 4;

    // Anchor the iso lattice about the canvas CENTER — see pattern-spec §"Granularity
    // Root Point". The iso projection steps screen-X by halfW (per c−r) and screen-Y by
    // halfH (per c+r); a pure translation of both origins by the per-axis centered phase
    // offset keeps the central stack fixed as gridDivisions changes the block size, while
    // the seeded per-cell height/color array (indexed by [r][c]) and the painter's draw
    // order are untouched. At gridDivisions default (granularity=1) the offsets vanish.
    const { ox } = centeredGridOrigin(width, height, halfW);
    const { oy } = centeredGridOrigin(width, height, halfH);
    const originX = -halfW * 2 + ox;
    const originY = -cubeH * maxStack - halfH * 2 + oy;

    // Pre-roll per-cell color + height (deterministic, row-major).
    const cellColor: string[][] = [];
    const cellHeight: number[][] = [];
    for (let r = 0; r < rows; r++) {
      const cr: string[] = [];
      const hr: number[] = [];
      for (let c = 0; c < cols; c++) {
        cr.push(fgColors[Math.floor(rand() * fgColors.length)]);
        hr.push(1 + Math.floor(rand() * maxStack));
      }
      cellColor.push(cr);
      cellHeight.push(hr);
    }

    // Painter's order: iterate so back cells draw before front ones.
    // Screen depth increases with (row + col); draw in ascending depth.
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        // Iso projection of grid cell (c, r) top-face center.
        const sx = originX + (c - r) * halfW;
        const baseY = originY + (c + r) * halfH;
        if (sx < -halfW * 3 || sx > width + halfW * 3) continue;
        if (baseY < -cubeH * maxStack - halfH * 3 || baseY > height + halfH * 3) continue;

        const stack = cellHeight[r][c];
        const topY = baseY - stack * cubeH;
        drawStack(ctx, sx, topY, halfW, halfH, stack * cubeH, cellColor[r][c], topBrightness, sideDarkness);
      }
    }
  },
};

function drawStack(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  halfW: number,
  halfH: number,
  riseH: number,
  color: string,
  topBrightness: number,
  sideDarkness: number,
): void {
  // Top rhombus (lightest).
  ctx.fillStyle = lighten(color, topBrightness);
  ctx.beginPath();
  ctx.moveTo(cx, topY - halfH);
  ctx.lineTo(cx + halfW, topY);
  ctx.lineTo(cx, topY + halfH);
  ctx.lineTo(cx - halfW, topY);
  ctx.closePath();
  ctx.fill();

  // Left face (medium / base color).
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx - halfW, topY);
  ctx.lineTo(cx, topY + halfH);
  ctx.lineTo(cx, topY + halfH + riseH);
  ctx.lineTo(cx - halfW, topY + riseH);
  ctx.closePath();
  ctx.fill();

  // Right face (darkest); sideDarkness controls the darken factor (formerly hardcoded 0.45). (pgen#2462)
  ctx.fillStyle = darken(color, sideDarkness);
  ctx.beginPath();
  ctx.moveTo(cx + halfW, topY);
  ctx.lineTo(cx, topY + halfH);
  ctx.lineTo(cx, topY + halfH + riseH);
  ctx.lineTo(cx + halfW, topY + riseH);
  ctx.closePath();
  ctx.fill();
}
